// 所有 Fugle 請求的唯一出口：快取、合併併發請求、依服務商額度限流，
// 並在上游失敗時回傳最近一次有效資料。邏輯不依賴 Cloudflare，方便測試與本機執行。

export type FugleCategory = 'intraday' | 'historical';

export interface StoredEntry {
  /** 上游回應：200 的內容，或 404（查無代碼）的負向快取 */
  status: 200 | 404;
  body: string;
  fetchedAt: number;
}

export interface GatewayStore {
  get(key: string): StoredEntry | undefined;
  set(key: string, entry: StoredEntry): void;
  getCooldown(category: FugleCategory): number;
  setCooldown(category: FugleCategory, until: number): void;
}

export type StaleReason = 'rate_limited' | 'upstream_error';

export type GatewayResult =
  | {
      ok: true;
      body: string;
      fetchedAt: number;
      cache: 'HIT' | 'MISS' | 'COALESCED' | 'STALE';
      staleReason?: StaleReason;
    }
  | { ok: false; status: number; error: string; retryAfterSec?: number };

export interface GatewayRequest {
  category: FugleCategory;
  /** 例：`intraday/quote/2330`，不含主機與金鑰 */
  path: string;
  ttlMs: number;
}

interface GatewayDeps {
  store: GatewayStore;
  apiKey: () => string | undefined;
  fetch?: typeof fetch;
  now?: () => number;
}

const BASE_URL = 'https://api.fugle.tw/marketdata/v1.0/stock/';
const TIMEOUT_MS = 8_000;
const NEGATIVE_TTL_MS = 5 * 60_000;
const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 15 * 60_000;
/** 上游斷線或逾時後先停幾秒，避免每個訪客都重試一次 */
const ERROR_BACKOFF_MS = 10_000;
/** 超過這個時間的舊資料不再拿來頂替 */
export const MAX_STALE_MS = 7 * 24 * 60 * 60_000;

/** Retry-After 可能是秒數（Fugle 會給小數）或 HTTP 日期 */
export function parseRetryAfterMs(value: string | null, now: number): number {
  if (!value) return DEFAULT_COOLDOWN_MS;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(ms)) return DEFAULT_COOLDOWN_MS;
  return Math.min(Math.max(ms, 1_000), MAX_COOLDOWN_MS);
}

export class FugleGateway {
  private inflight = new Map<string, Promise<GatewayResult>>();
  private errorUntil = new Map<string, number>();
  private readonly store: GatewayStore;
  private readonly apiKey: () => string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(deps: GatewayDeps) {
    this.store = deps.store;
    this.apiKey = deps.apiKey;
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
  }

  async get(req: GatewayRequest): Promise<GatewayResult> {
    const now = this.now();
    const entry = this.store.get(req.path);

    if (entry) {
      const ttl = entry.status === 404 ? NEGATIVE_TTL_MS : req.ttlMs;
      if (now - entry.fetchedAt < ttl) {
        return entry.status === 404
          ? { ok: false, status: 404, error: 'Fugle error: 404' }
          : { ok: true, body: entry.body, fetchedAt: entry.fetchedAt, cache: 'HIT' };
      }
    }

    const pending = this.inflight.get(req.path);
    if (pending) {
      const result = await pending;
      return result.ok && result.cache === 'MISS' ? { ...result, cache: 'COALESCED' } : result;
    }

    const cooldownUntil = this.store.getCooldown(req.category);
    if (cooldownUntil > now) return this.fallback(req, 'rate_limited', 429, cooldownUntil - now);
    const errorUntil = this.errorUntil.get(req.path) ?? 0;
    if (errorUntil > now) return this.fallback(req, 'upstream_error', 502, errorUntil - now);

    const task = this.fetchUpstream(req).finally(() => this.inflight.delete(req.path));
    this.inflight.set(req.path, task);
    return task;
  }

  private async fetchUpstream(req: GatewayRequest): Promise<GatewayResult> {
    const apiKey = this.apiKey();
    if (!apiKey) return { ok: false, status: 500, error: 'FUGLE_API_KEY is not configured' };

    const startedAt = this.now();
    try {
      const res = await this.fetchImpl(BASE_URL + req.path, {
        headers: { 'X-API-KEY': apiKey },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await res.text();
      const now = this.now();
      console.log(JSON.stringify({ event: 'fugle_upstream', path: req.path, status: res.status, ms: now - startedAt }));

      if (res.status === 429) {
        const wait = parseRetryAfterMs(res.headers.get('retry-after'), now);
        this.store.setCooldown(req.category, now + wait);
        return this.fallback(req, 'rate_limited', 429, wait);
      }

      // 額度用完就先停，等服務商說的重設時間，不去撞 429。
      // Fugle 每個回應都帶 Retry-After（距離重設的秒數），成功的回應也有。
      if (res.headers.get('x-ratelimit-remaining') === '0') {
        this.store.setCooldown(req.category, now + parseRetryAfterMs(res.headers.get('retry-after'), now));
      }

      if (res.ok) {
        JSON.parse(body); // 上游偶爾回 HTML 錯誤頁，不能存進快取
        this.errorUntil.delete(req.path);
        this.store.set(req.path, { status: 200, body, fetchedAt: now });
        return { ok: true, body, fetchedAt: now, cache: 'MISS' };
      }
      if (res.status === 404) {
        this.store.set(req.path, { status: 404, body: '', fetchedAt: now });
        return { ok: false, status: 404, error: 'Fugle error: 404' };
      }
      if (res.status === 400) return { ok: false, status: 400, error: 'Fugle error: 400' };
      return this.upstreamFailed(req, `Fugle error: ${res.status}`);
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'Error';
      console.error(JSON.stringify({ event: 'fugle_upstream_failed', path: req.path, reason, ms: this.now() - startedAt }));
      return this.upstreamFailed(req, 'Fugle is not reachable');
    }
  }

  private upstreamFailed(req: GatewayRequest, error: string): GatewayResult {
    this.errorUntil.set(req.path, this.now() + ERROR_BACKOFF_MS);
    return this.fallback(req, 'upstream_error', 502, ERROR_BACKOFF_MS, error);
  }

  /** 有最近一次有效資料就標記為 STALE 回傳，否則回報錯誤與建議等待時間 */
  private fallback(
    req: GatewayRequest,
    staleReason: StaleReason,
    status: number,
    waitMs: number,
    error = staleReason === 'rate_limited' ? 'Fugle rate limit reached' : 'Fugle is not reachable'
  ): GatewayResult {
    const entry = this.store.get(req.path);
    if (entry?.status === 200 && this.now() - entry.fetchedAt < MAX_STALE_MS) {
      return { ok: true, body: entry.body, fetchedAt: entry.fetchedAt, cache: 'STALE', staleReason };
    }
    return { ok: false, status, error, retryAfterSec: Math.ceil(waitMs / 1000) };
  }
}

export class MemoryStore implements GatewayStore {
  private entries = new Map<string, StoredEntry>();
  private cooldowns = new Map<FugleCategory, number>();
  get(key: string) { return this.entries.get(key); }
  set(key: string, entry: StoredEntry) { this.entries.set(key, entry); }
  getCooldown(category: FugleCategory) { return this.cooldowns.get(category) ?? 0; }
  setCooldown(category: FugleCategory, until: number) { this.cooldowns.set(category, until); }
}
