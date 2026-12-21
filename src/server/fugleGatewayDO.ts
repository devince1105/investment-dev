import { DurableObject } from 'cloudflare:workers';
import {
  FugleGateway,
  MAX_STALE_MS,
  type FugleCategory,
  type GatewayRequest,
  type GatewayResult,
  type GatewayStore,
  type StoredEntry,
} from './fugleGateway';
import { IssuedShares, type SharesList } from './issuedShares';
import type { MarketData } from './marketData';

/** 全站共用一個實例，所有地區的請求都經過它，才能真正合併請求並共用額度 */
export class FugleGatewayDO extends DurableObject<{ FUGLE_API_KEY?: string }> implements MarketData {
  private readonly gateway: FugleGateway;
  private readonly shares: IssuedShares;

  constructor(ctx: DurableObjectState, env: { FUGLE_API_KEY?: string }) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, status INTEGER NOT NULL, body TEXT NOT NULL, fetched_at INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    sql.exec('DELETE FROM entries WHERE fetched_at < ?', Date.now() - MAX_STALE_MS);

    const getMeta = (key: string) =>
      sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value;
    const setMeta = (key: string, value: string) => {
      sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value);
    };

    const store: GatewayStore = {
      get: (key) => {
        const row = sql
          .exec<{ status: number; body: string; fetched_at: number }>('SELECT status, body, fetched_at FROM entries WHERE key = ?', key)
          .toArray()[0];
        return row && { status: row.status as StoredEntry['status'], body: row.body, fetchedAt: row.fetched_at };
      },
      set: (key, entry) => {
        sql.exec(
          'INSERT OR REPLACE INTO entries (key, status, body, fetched_at) VALUES (?, ?, ?, ?)',
          key, entry.status, entry.body, entry.fetchedAt
        );
      },
      getCooldown: (category: FugleCategory) => Number(getMeta(`cooldown:${category}`) ?? 0),
      setCooldown: (category, until) => setMeta(`cooldown:${category}`, String(until)),
    };

    this.gateway = new FugleGateway({ store, apiKey: () => env.FUGLE_API_KEY });
    this.shares = new IssuedShares({
      store: {
        load: (id) => {
          const value = getMeta(`shares:${id}`);
          return value ? (JSON.parse(value) as SharesList) : undefined;
        },
        save: (id, list) => setMeta(`shares:${id}`, JSON.stringify(list)),
      },
      waitUntil: (task) => ctx.waitUntil(task),
    });
  }

  fetchFugle(request: GatewayRequest): Promise<GatewayResult> {
    return this.gateway.get(request);
  }

  async fetchQuote(symbol: string, request: GatewayRequest) {
    const [result, issuedShares] = await Promise.all([this.gateway.get(request), this.shares.get(symbol)]);
    return { result, issuedShares };
  }
}
