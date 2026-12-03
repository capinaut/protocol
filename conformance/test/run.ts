// Runs the suite against the mock provider: it must pass when the provider is
// correct, and fail when a fact lacks its source block.
import assert from "node:assert/strict";
import { runSuite } from "../src/suite.ts";
import { startMock } from "./mock-server.ts";

const fixtures = { resolve: { ticker: "EXB", mic: "XBUL" }, search_query: "net interest income" };

const good = await startMock();
const ok = await runSuite({ url: good.url, fixtures });
good.server.close();
const failures = ok.filter((r) => r.status === "fail");
for (const r of ok) console.log(`${r.status.padEnd(4)}  ${r.check}${r.detail ? `: ${r.detail}` : ""}`);
assert.equal(failures.length, 0, `conforming mock failed: ${JSON.stringify(failures)}`);
assert.ok(ok.some((r) => r.check === "get_facts" && r.status === "pass"));

const bad = await startMock(0, true);
const broken = await runSuite({ url: bad.url, fixtures });
bad.server.close();
const factCheck = broken.find((r) => r.check === "get_facts");
assert.equal(factCheck?.status, "fail", "suite must reject a fact without a source block");
assert.match(factCheck?.detail ?? "", /source/);

console.log("\nconformance suite self-test: ok");
