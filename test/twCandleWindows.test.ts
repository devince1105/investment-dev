import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candleWindows, taipeiDate } from '../src/lib/twCandleWindows.ts';

test('closed years keep the same query from day to day', () => {
  const a = candleWindows('2024-03-01', '2026-12-21');
  const b = candleWindows('2024-03-02', '2026-12-22');
  assert.deepEqual(a.filter((w) => w.closed), b.filter((w) => w.closed));
  assert.deepEqual(a.at(-1), { from: '2026-01-01', to: '2026-12-21', closed: false });
  assert.equal(a.length, 3);
});

test('uses the Taipei date', () => {
  assert.equal(taipeiDate(new Date('2026-12-21T16:00:00Z')), '2026-12-22');
});
