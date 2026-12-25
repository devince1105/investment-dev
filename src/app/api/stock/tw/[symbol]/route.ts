import { NextRequest, NextResponse } from 'next/server';
import { getMarketData, normalizeTwSymbol } from '@/server/marketData';

export const dynamic = 'force-dynamic';

// 前端每 60 秒更新一次。45 秒讓不同訪客共用同一份報價，資料也不會落後太多
const QUOTE_TTL_MS = 45_000;

/** Fugle 的時間是微秒 */
function microsToIso(value: unknown): string | null {
  return typeof value === 'number' && value > 0 ? new Date(value / 1000).toISOString() : null;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ symbol: string }> }
) {
  const symbol = normalizeTwSymbol((await params).symbol);
  if (!symbol) return NextResponse.json({ error: 'Invalid symbol' }, { status: 400 });

  try {
    const { result, issuedShares } = await getMarketData().fetchQuote(symbol, {
      category: 'intraday',
      path: `intraday/quote/${symbol}`,
      ttlMs: QUOTE_TTL_MS,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        {
          status: result.status,
          headers: result.retryAfterSec ? { 'Retry-After': String(result.retryAfterSec) } : undefined,
        }
      );
    }

    const quote = JSON.parse(result.body);
    const fetchedAt = new Date(result.fetchedAt).toISOString();

    // 總市值 = 已發行股數（ETF 為發行單位數）× 現價（盤前沒有成交價時用昨收）
    const capPrice = quote.lastPrice ?? quote.previousClose ?? null;
    const marketCap = issuedShares && capPrice ? issuedShares * capPrice : null;

    return NextResponse.json(
      {
        symbol: quote.symbol ?? symbol,
        name: quote.name ?? symbol,
        logo: null,
        lastPrice: quote.lastPrice ?? null,
        openPrice: quote.openPrice ?? null,
        highPrice: quote.highPrice ?? null,
        lowPrice: quote.lowPrice ?? null,
        previousClose: quote.previousClose ?? null,
        change: quote.change ?? null,
        changePercent: quote.changePercent ?? null,
        marketCap,
        // 交易所的資料時間；fetchedAt 是我們向 Fugle 取得的時間
        timestamp: microsToIso(quote.lastUpdated) ?? fetchedAt,
        fetchedAt,
        stale: result.cache === 'STALE',
        staleReason: result.staleReason ?? null,
      },
      { headers: { 'X-Cache': result.cache } }
    );
  } catch (err) {
    console.error(`[API] TW quote failed for ${symbol}: ${err instanceof Error ? err.message : 'unknown'}`);
    return NextResponse.json({ error: 'Quote service unavailable' }, { status: 502 });
  }
}
