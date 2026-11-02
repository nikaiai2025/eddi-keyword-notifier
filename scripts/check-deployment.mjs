import { readFileSync } from "node:fs";
const app = process.argv[2];
if (!["web", "discord-bot"].includes(app)) throw new Error("Unknown application");
const ids = ["web","discord-bot"].map(name => readFileSync(new URL(`../apps/${name}/wrangler.jsonc`,import.meta.url),"utf8").match(/"database_id"\s*:\s*"([0-9a-f-]+)"/i)?.[1]);
if (ids.some(id => !id || id === "00000000-0000-0000-0000-000000000000") || ids[0] !== ids[1]) {
  console.error("D1の準備が必要です。apps/web/README.md の手順で両Workerに同じdatabase_idを設定してください。");
  process.exit(1);
}
