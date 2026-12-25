This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## 部署到 Cloudflare Workers

```bash
npx wrangler secret put FUGLE_API_KEY   # 台股（第一次設定）
npx wrangler secret put SERP_API_KEY    # 美股（第一次設定）
npm test
pnpm cf:deploy
```

請用 `cf:deploy`，不要直接執行 `opennextjs-cloudflare deploy`：打包工具會把 `.env*` 寫進產物，`scripts/strip-worker-env.mjs` 會移除其中的密鑰。

## 台股資料與快取

所有 Fugle 請求都經過 Durable Object `FugleGatewayDO`（全站一個實例），程式在 `src/server/`。

| 資料 | 快取時間 |
| --- | --- |
| 報價 | 45 秒 |
| 當日分線 | 60 秒 |
| 今年的日線 | 5 分鐘 |
| 過去年份的日線 | 3 天 |
| 查無代碼 | 5 分鐘 |
| 已發行股數 | 24 小時，在背景更新 |

- **合併請求**：同一筆資料同時只會向 Fugle 查一次。
- **限流**：依 Fugle 的 `X-RateLimit-Remaining` 與 `Retry-After` 停止請求。免費方案是日內、歷史行情各 60 次／分鐘。
- **降級**：限流或中斷時回傳最近一次有效資料（最多 7 天前），API 帶 `stale: true`，畫面顯示「延遲資料」與資料時間。
- **除錯**：報價 API 的 `X-Cache` 標頭是 `HIT`、`MISS`、`COALESCED` 或 `STALE`；`npx wrangler tail` 可看到每次上游請求的 `fugle_upstream` 紀錄。
- **已知限制**：櫃買中心不接受 Cloudflare 的連線，所以上櫃股票沒有總市值。

`wrangler.jsonc` 的 migration `v1` 建立了 Durable Object。部署後不能用 `wrangler rollback` 退回建立之前的版本，要退回請 `git revert` 後重新部署。
