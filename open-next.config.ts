import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

// 報價與 K 線的 fetch 快取（revalidate）存在 R2，避免重複消耗 SerpAPI 額度
export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
});
