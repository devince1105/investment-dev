// Worker 進入點：OpenNext 產生的網站，加上 Fugle 閘道的 Durable Object
// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- 建置前檔案還不存在，建置後則沒有錯誤
// @ts-ignore 這個檔案由 `opennextjs-cloudflare build` 產生
import openNext from './.open-next/worker.js';

export { FugleGatewayDO } from './src/server/fugleGatewayDO';

export default { fetch: openNext.fetch };
