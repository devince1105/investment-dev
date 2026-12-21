import { NextRequest, NextResponse } from 'next/server';
import { addDays, candleWindows, taipeiDate } from '@/lib/twCandleWindows';
import { getMarketData, normalizeTwSymbol } from '@/server/marketData';

export const dynamic = 'force-dynamic';

// How many calendar days of history we want per period, tuned to what
// the client actually plots (1D/1W slice to 120 points; 1M takes all).
const RANGE_BY_PERIOD: Record<string, number> = {
  '1D': 400,   // ~ last 270 trading days → 120-point slice has headroom
  '1W': 1100,  // ~ 3 years → ~150 weekly candles
  '1M': 2600,  // ~ 7+ years → ~85 monthly candles
};

const INTRADAY_TTL_MS = 60_000;
const CURRENT_YEAR_TTL_MS = 5 * 60_000;
const CLOSED_YEAR_TTL_MS = 3 * 24 * 60 * 60_000;

type FugleCandle = {
  date?: string;
  time?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
};

type CandleResult = {
  data: FugleCandle[];
  stale: boolean;
  failure?: { status: number; error: string; retryAfterSec?: number };
};

async function fetchCandles(category: 'intraday' | 'historical', path: string, ttlMs: number): Promise<CandleResult> {
  const result = await getMarketData().fetchFugle({ category, path, ttlMs });
  if (!result.ok) return { data: [], stale: false, failure: result };
  const json = JSON.parse(result.body);
  return { data: Array.isArray(json.data) ? json.data : [], stale: result.cache === 'STALE' };
}

function fetchHistory(symbol: string, from: string, to: string, ttlMs: number) {
  return fetchCandles('historical', `historical/candles/${symbol}?from=${from}&to=${to}`, ttlMs);
}

const pick = (c: FugleCandle, time: string) => ({
  time,
  open: c.open,
  high: c.high,
  low: c.low,
  close: c.close,
  volume: c.volume,
});

/** 完全沒有資料可以畫時，把上游的狀態告訴前端 */
function failed(symbol: string, period: string, failure: NonNullable<CandleResult['failure']>) {
  return NextResponse.json(
    { symbol, period, chartData: [], error: failure.error },
    {
      status: failure.status,
      headers: failure.retryAfterSec ? { 'Retry-After': String(failure.retryAfterSec) } : undefined,
    }
  );
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ symbol: string }> }
) {
  const symbol = normalizeTwSymbol((await params).symbol);
  const period = request.nextUrl.searchParams.get('period') || '1D';
  if (!symbol) return NextResponse.json({ error: 'Invalid symbol' }, { status: 400 });

  try {
    const now = new Date();
    const today = taipeiDate(now);

    // ── Intraday branch, with weekend/holiday backfill ──
    if (period === '1H') {
      const path = `intraday/candles/${symbol}`;
      let result = await fetchCandles('intraday', path, INTRADAY_TTL_MS);

      if (result.data.length === 0 && !result.failure) {
        // Find the most recent trading day via a short historical query.
        // Fugle returns historical in descending order; first entry = latest trading day.
        const recent = await fetchHistory(symbol, addDays(today, -10), today, CURRENT_YEAR_TTL_MS);
        const lastDate = recent.data[0]?.date;
        if (lastDate) result = await fetchCandles('intraday', `${path}?date=${lastDate}`, INTRADAY_TTL_MS);
      }

      if (result.failure) return failed(symbol, period, result.failure);
      return NextResponse.json({
        symbol,
        period,
        chartData: result.data.map((c) => pick(c, c.time || c.date || now.toISOString())),
        stale: result.stale,
      });
    }

    // ── Historical (1D / 1W / 1M) ──
    const start = addDays(today, -(RANGE_BY_PERIOD[period] ?? RANGE_BY_PERIOD['1D']));
    const results = await Promise.all(
      candleWindows(start, today).map((w) =>
        fetchHistory(symbol, w.from, w.to, w.closed ? CLOSED_YEAR_TTL_MS : CURRENT_YEAR_TTL_MS)
      )
    );

    const byDate = new Map<string, FugleCandle>();
    for (const candle of results.flatMap((r) => r.data)) {
      if (candle.date && candle.date >= start && candle.open !== undefined) byDate.set(candle.date, candle);
    }

    // 404 代表該年份沒有資料（例如尚未上市），不算失敗
    const failure = results.find((r) => r.failure && r.failure.status !== 404)?.failure;
    if (byDate.size === 0) {
      return failed(symbol, period, failure ?? { status: 404, error: 'No historical data returned' });
    }

    return NextResponse.json({
      symbol,
      period,
      chartData: [...byDate.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, candle]) => pick(candle, date)),
      // 有一段抓不到時圖表會少資料，同樣要讓使用者知道
      stale: Boolean(failure) || results.some((r) => r.stale),
    });
  } catch (err) {
    console.error(`[API] TW candles failed for ${symbol}: ${err instanceof Error ? err.message : 'unknown'}`);
    return NextResponse.json({ error: 'Chart service unavailable' }, { status: 502 });
  }
}
