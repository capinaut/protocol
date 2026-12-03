#!/usr/bin/env node
// capinaut-conformance <config.json>
//   config: {"url": "https://provider.example/mcp",
//            "bearer_env": "PROVIDER_API_KEY",        (optional: read the key from this env var)
//            "fixtures": {"resolve": {"ticker": "AAPL", "mic": "XNAS"}, "search_query": "revenue"}}
import { readFileSync } from "node:fs";
import { runSuite, type Config } from "./suite.ts";

const path = process.argv[2];
if (!path) {
  console.error("usage: capinaut-conformance <config.json>");
  process.exit(2);
}
const raw = JSON.parse(readFileSync(path, "utf8"));
const headers: Record<string, string> = { ...(raw.headers ?? {}) };
if (raw.bearer_env) {
  const key = process.env[raw.bearer_env];
  if (!key) {
    console.error(`environment variable ${raw.bearer_env} is not set`);
    process.exit(2);
  }
  headers.Authorization = `Bearer ${key}`;
}
const config: Config = { url: raw.url, headers, fixtures: raw.fixtures };

const results = await runSuite(config);
const mark = { pass: "PASS", fail: "FAIL", skip: "SKIP" } as const;
for (const r of results) console.log(`${mark[r.status]}  ${r.check}${r.detail ? `: ${r.detail}` : ""}`);
const failed = results.filter((r) => r.status === "fail").length;
const passed = results.filter((r) => r.status === "pass").length;
console.log(`\n${passed} passed, ${failed} failed, ${results.length - passed - failed} skipped`);
process.exit(failed ? 1 : 0);
