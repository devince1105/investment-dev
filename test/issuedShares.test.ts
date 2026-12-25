import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IssuedShares, type SharesList } from '../src/server/issuedShares.ts';

function setup(tpex: () => Promise<Response>) {
  const clock = { now: 1_000_000 };
  const saved = new Map<string, SharesList>();
  const calls: string[] = [];
  const create = () => new IssuedShares({
    store: { load: (id) => saved.get(id), save: (id, list) => { saved.set(id, list); } },
    now: () => clock.now,
    firstLoadWaitMs: 50,
    fetch: async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('tpex')) return tpex();
      return Response.json(url.includes('t187ap47')
        ? [{ 基金代號: '0050', '發行單位數/轉換數': '1,000' }]
        : [{ 公司代號: '2330', 已發行普通股數或TDR原股發行股數: '25,000' }]);
    },
  });
  return { create, clock, calls };
}

test('a hanging OTC list does not hold up the quote', async () => {
  const { create } = setup(() => new Promise(() => {}));
  const startedAt = Date.now();
  assert.equal(await create().get('2330'), 25_000);
  assert.ok(Date.now() - startedAt < 500);
});

test('a failing list is retried hourly, not on every request or restart', async () => {
  const { create, clock, calls } = setup(async () => new Response('', { status: 403 }));
  const first = create();
  await first.get('2330');
  await new Promise((r) => setTimeout(r, 10));
  await first.get('0050');
  assert.equal(await create().get('6488'), null);
  assert.equal(calls.length, 3);

  clock.now += 60 * 60_000;
  await create().get('2330');
  assert.equal(calls.length, 4);
  assert.ok(calls[3].includes('tpex'));
});
