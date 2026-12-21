// OpenNext 會把 .env* 的所有變數打包進 Worker，部署前只保留公開的 NEXT_PUBLIC_*
// 其他值改由 Cloudflare secrets 提供（本機預覽則放 .dev.vars）
import { readFileSync, writeFileSync } from "node:fs";

const file = ".open-next/cloudflare/next-env.mjs";
const source = readFileSync(file, "utf8");

const stripped = source.replace(/^(export const \w+ = )(\{.*\});?$/gm, (_, head, json) => {
  const vars = Object.entries(JSON.parse(json)).filter(([name]) => name.startsWith("NEXT_PUBLIC_"));
  return `${head}${JSON.stringify(Object.fromEntries(vars))};`;
});

const names = [...stripped.matchAll(/"([A-Z][A-Z0-9_]+)":/g)].map((m) => m[1]);
if (names.some((name) => !name.startsWith("NEXT_PUBLIC_"))) {
  throw new Error(`${file} 的格式有變，無法清除機密變數，停止部署`);
}

writeFileSync(file, stripped);
console.log("Worker 內保留的環境變數：", [...new Set(names)].join(", ") || "（無）");
