// 台股已發行股數（用來算總市值）：上市取自證交所、上櫃取自櫃買中心、
// 上市 ETF 取證交所基金資料的發行單位數。清單免金鑰，每天更新一次。
//
// 櫃買中心不接受 Cloudflare 的連線：會卡住 30 到 60 秒再回 520/525，或直接回 403。
// 所以每份清單都有逾時、各自記錄結果，而且在背景更新，不讓報價等它。

interface ListSource {
  id: string;
  url: string;
  codeKey: string;
  sharesKey: string;
}

/** 順序由低到高優先，後面的來源會覆蓋前面同代號的資料 */
const SOURCES: ListSource[] = [
  { id: 'etf', url: 'https://openapi.twse.com.tw/v1/opendata/t187ap47_L', codeKey: '基金代號', sharesKey: '發行單位數/轉換數' },
  { id: 'otc', url: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', codeKey: 'SecuritiesCompanyCode', sharesKey: 'IssueShares' },
  { id: 'listed', url: 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L', codeKey: '公司代號', sharesKey: '已發行普通股數或TDR原股發行股數' },
];

const LIST_TIMEOUT_MS = 5_000;
const REFRESH_MS = 24 * 60 * 60_000;
const RETRY_MS = 60 * 60_000;
/** 完全沒有資料時，第一個報價最多等這麼久 */
const FIRST_LOAD_WAIT_MS = 1_500;

export interface SharesList {
  shares: Record<string, number>;
  /** 上次成功時間，0 代表從未成功 */
  fetchedAt: number;
  /** 下次可以再抓的時間 */
  nextAttemptAt: number;
}

export interface SharesStore {
  load(id: string): SharesList | undefined;
  save(id: string, list: SharesList): void;
}

interface SharesDeps {
  store: SharesStore;
  fetch?: typeof fetch;
  now?: () => number;
  waitUntil?: (task: Promise<unknown>) => void;
  firstLoadWaitMs?: number;
}

export class IssuedShares {
  private lists = new Map<string, SharesList>();
  private pending: Promise<void> | null = null;
  private readonly deps: SharesDeps;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(deps: SharesDeps) {
    this.deps = deps;
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
    for (const { id } of SOURCES) {
      const saved = deps.store.load(id);
      if (saved) this.lists.set(id, saved);
    }
  }

  async get(symbol: string): Promise<number | null> {
    const due = SOURCES.filter(({ id }) => (this.lists.get(id)?.nextAttemptAt ?? 0) <= this.now());
    if (due.length > 0 && !this.pending) {
      this.pending = Promise.all(due.map((source) => this.refresh(source)))
        .then(() => undefined)
        .finally(() => { this.pending = null; });
      this.deps.waitUntil?.(this.pending);
    }
    const found = this.lookup(symbol);
    if (found !== null || !this.pending) return found;

    // 還沒有任何清單時才等，而且有上限；已經有清單就代表查不到，直接回 null
    if (![...this.lists.values()].some((list) => list.fetchedAt > 0)) {
      await Promise.race([
        this.pending,
        new Promise((resolve) => setTimeout(resolve, this.deps.firstLoadWaitMs ?? FIRST_LOAD_WAIT_MS)),
      ]);
    }
    return this.lookup(symbol);
  }

  private lookup(symbol: string): number | null {
    for (const { id } of [...SOURCES].reverse()) {
      const shares = this.lists.get(id)?.shares[symbol];
      if (shares) return shares;
    }
    return null;
  }

  private async refresh({ id, url, codeKey, sharesKey }: ListSource): Promise<void> {
    const startedAt = this.now();
    try {
      const res = await this.fetchImpl(url, { cache: 'no-store', signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows: Record<string, string>[] = await res.json();
      const shares: Record<string, number> = {};
      for (const row of rows) {
        const code = String(row[codeKey] ?? '').trim();
        const count = Number(String(row[sharesKey] ?? '').replace(/,/g, ''));
        if (code && count > 0) shares[code] = count;
      }
      if (Object.keys(shares).length === 0) throw new Error('empty list');
      this.put(id, { shares, fetchedAt: this.now(), nextAttemptAt: this.now() + REFRESH_MS });
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Error';
      console.warn(JSON.stringify({ event: 'shares_list_failed', list: id, reason, ms: this.now() - startedAt }));
      const previous = this.lists.get(id);
      this.put(id, {
        shares: previous?.shares ?? {},
        fetchedAt: previous?.fetchedAt ?? 0,
        nextAttemptAt: this.now() + RETRY_MS,
      });
    }
  }

  private put(id: string, list: SharesList) {
    this.lists.set(id, list);
    this.deps.store.save(id, list);
  }
}
