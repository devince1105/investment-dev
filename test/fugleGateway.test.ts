import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FugleGateway, MAX_STALE_MS, MemoryStore, parseRetryAfterMs } from '../src/server/fugleGateway.ts';

/** 測試裡直接讀取成功或失敗兩種結果的欄位 */
type Flat = { ok: boolean; body: string; fetchedAt: number; cache?: string; staleReason?: string; status?: number };

const QUOTE = { category: 'intraday', path: 'intraday/quote/2330', ttlMs: 45_000 } as const;
const quote = (symbol: string) => ({ ...QUOTE, path: `intraday/quote/${symbol}` });
const ok = (price: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ lastPrice: price }), { headers: { 'retry-after': '42', ...headers } });

function setup(respond: (call: number, url: string) => Response | Promise<Response>, store = new MemoryStore()) {
  const clock = { now: 1_000_000 };
  const calls: string[] = [];
  const gateway = new FugleGateway({
    store,
    apiKey: () => 'test-key',
    now: () => clock.now,
    fetch: async (input) => {
      calls.push(String(input));
      return respond(calls.length, String(input));
    },
  });
  return { gateway, clock, calls, store };
}

test('serves from cache inside the TTL and refreshes after it', async () => {
  const { gateway, clock, calls } = setup((n) => ok(n));
  assert.equal((await gateway.get(QUOTE) as Flat).cache, 'MISS');
  clock.now += 44_999;
  const hit = await gateway.get(QUOTE) as Flat;
  assert.deepEqual([hit.cache, JSON.parse(hit.body).lastPrice, hit.fetchedAt], ['HIT', 1, 1_000_000]);
  clock.now += 1;
  assert.equal((await gateway.get(QUOTE) as Flat).cache, 'MISS');
  assert.equal(calls.length, 2);
});

test('merges 100 concurrent requests for one symbol into one upstream call', async () => {
  const { gateway, calls } = setup(async () => { await new Promise((r) => setTimeout(r, 20)); return ok(1); });
  const results = await Promise.all(Array.from({ length: 100 }, () => gateway.get(QUOTE))) as Flat[];
  assert.equal(calls.length, 1);
  assert.equal(results.filter((r) => r.cache === 'MISS').length, 1);
  assert.equal(results.filter((r) => r.cache === 'COALESCED').length, 99);
});

test('on 429 returns the last valid quote, marked stale, and stays quiet until Retry-After', async () => {
  const { gateway, clock, calls } = setup((n) =>
    n === 2 ? new Response('{}', { status: 429, headers: { 'retry-after': '30' } }) : ok(n));
  await gateway.get(QUOTE);
  clock.now += 60_000;
  for (let i = 0; i < 10; i++) {
    const stale = await gateway.get(QUOTE) as Flat;
    assert.deepEqual([stale.cache, stale.staleReason, stale.fetchedAt], ['STALE', 'rate_limited', 1_000_000]);
  }
  assert.equal(calls.length, 2);
  clock.now += 30_000;
  assert.equal((await gateway.get(QUOTE) as Flat).cache, 'MISS');
});

test('on 429 without earlier data reports 429 with the wait time', async () => {
  const { gateway } = setup(() => new Response('{}', { status: 429, headers: { 'retry-after': '29.4' } }));
  assert.deepEqual(await gateway.get(QUOTE), { ok: false, status: 429, error: 'Fugle rate limit reached', retryAfterSec: 30 });
});

test('stops before a 429 when the provider says no requests remain', async () => {
  const { gateway, clock, calls } = setup((n) => ok(n, { 'x-ratelimit-remaining': '0', 'retry-after': '12' }));
  assert.equal((await gateway.get(QUOTE) as Flat).cache, 'MISS');
  assert.equal((await gateway.get(quote('2317')) as Flat).status, 429);
  assert.equal(calls.length, 1);
  clock.now += 12_000;
  assert.equal((await gateway.get(quote('2317')) as Flat).cache, 'MISS');
});

test('a cooldown covers its own quota only and survives a restart', async () => {
  const limited = () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
  const first = setup((_n, url) => (url.includes('intraday') ? limited() : ok(1)));
  await first.gateway.get(QUOTE);
  const history = { category: 'historical', path: 'historical/candles/2330', ttlMs: 1 } as const;
  assert.equal((await first.gateway.get(history) as Flat).cache, 'MISS');

  const restarted = setup(() => ok(1), first.store as MemoryStore);
  assert.equal((await restarted.gateway.get(quote('2317')) as Flat).status, 429);
  assert.equal(restarted.calls.length, 0);
});

test('on outage returns stale data and backs off instead of retrying for every visitor', async () => {
  const { gateway, clock, calls } = setup((n) => { if (n === 2) throw new TypeError('network'); return ok(n); });
  await gateway.get(QUOTE);
  clock.now += 60_000;
  assert.equal((await gateway.get(QUOTE) as Flat).staleReason, 'upstream_error');
  await gateway.get(QUOTE);
  assert.equal(calls.length, 2);
  clock.now += 10_000;
  assert.equal((await gateway.get(QUOTE) as Flat).cache, 'MISS');
});

test('does not cache an error page and does not serve data past the stale limit', async () => {
  const { gateway, clock } = setup((n) => (n === 1 ? ok(1) : new Response('<html>')));
  await gateway.get(QUOTE);
  clock.now += 60_000;
  assert.equal((await gateway.get(QUOTE) as Flat).cache, 'STALE');
  clock.now += MAX_STALE_MS;
  assert.equal((await gateway.get(QUOTE) as Flat).ok, false);
});

test('remembers unknown symbols', async () => {
  const { gateway, calls } = setup(() => new Response('{}', { status: 404 }));
  assert.equal((await gateway.get(QUOTE) as Flat).status, 404);
  assert.equal((await gateway.get(QUOTE) as Flat).status, 404);
  assert.equal(calls.length, 1);
});

test('never exposes the API key or a 401 from upstream', async () => {
  const { gateway } = setup(() => new Response('bad key test-key', { status: 401 }));
  const result = await gateway.get(QUOTE) as Flat;
  assert.equal(result.status, 502);
  assert.ok(!JSON.stringify(result).includes('test-key'));
});

test('parses Retry-After as seconds, decimals, dates, and falls back when missing', () => {
  assert.equal(parseRetryAfterMs('59.957', 0), 59_957);
  assert.equal(parseRetryAfterMs('Thu, 01 Jan 1970 00:00:20 GMT', 0), 20_000);
  assert.equal(parseRetryAfterMs(null, 0), 60_000);
  assert.equal(parseRetryAfterMs('0', 0), 1_000);
  assert.equal(parseRetryAfterMs('999999', 0), 15 * 60_000);
});
