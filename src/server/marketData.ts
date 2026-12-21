import { getCloudflareContext } from '@opennextjs/cloudflare';
import { FugleGateway, MemoryStore, type GatewayRequest, type GatewayResult } from './fugleGateway';
import { IssuedShares } from './issuedShares';

export interface MarketData {
  fetchFugle(request: GatewayRequest): Promise<GatewayResult>;
  fetchQuote(symbol: string, request: GatewayRequest): Promise<{ result: GatewayResult; issuedShares: number | null }>;
}

let local: MarketData | null = null;

/** `next dev` 沒有 Durable Object，改用同一套邏輯的記憶體版本 */
function getLocal(): MarketData {
  if (!local) {
    const gateway = new FugleGateway({ store: new MemoryStore(), apiKey: () => process.env.FUGLE_API_KEY });
    const shares = new IssuedShares({ store: { load: () => undefined, save: () => {} } });
    local = {
      fetchFugle: (request) => gateway.get(request),
      fetchQuote: async (symbol, request) => {
        const [result, issuedShares] = await Promise.all([gateway.get(request), shares.get(symbol)]);
        return { result, issuedShares };
      },
    };
  }
  return local;
}

interface GatewayNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): unknown;
}

export function getMarketData(): MarketData {
  let namespace: GatewayNamespace | undefined;
  try {
    namespace = (getCloudflareContext().env as { FUGLE_GATEWAY?: GatewayNamespace }).FUGLE_GATEWAY;
  } catch {
    // 不在 Workers 環境
  }
  if (!namespace) return getLocal();
  return namespace.get(namespace.idFromName('fugle')) as MarketData;
}

/** 台股代號：4 到 6 碼數字，ETF 或特別股可能多一個英文字母。無效時回傳 null */
export function normalizeTwSymbol(raw: string): string | null {
  const symbol = raw.toUpperCase().replace(/\.TWO?$/, '');
  return /^\d{4,6}[A-Z]?$/.test(symbol) ? symbol : null;
}
