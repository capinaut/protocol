// A tiny conforming provider over fixture data, used to test the suite itself.
//   node test/mock-server.ts [port] [--broken]
// --broken drops the source block from facts, which the suite must catch.
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { TOOLS } from "../src/schemas.ts";

type Json = Record<string, any>;
const NOW = "2026-12-03T00:00:00Z";
const licence = { name: "Fixture data", redistribution: "allowed" };
const filed = (locator?: Json) => ({
  provider: "mock", document_id: "doc-1", url: "https://example.com/doc-1.pdf", title: "Annual report 2025",
  issuer_id: "iss-1", filed_at: "2026-03-31", as_of: NOW, language: "en", licence, origin: { kind: "as_filed" },
  ...(locator ? { locator } : {}),
});
const issuer = { issuer_id: "iss-1", name: "Example Bank AD", lei: "529900T8BM49AURSDO55", country: "BG" };
const listing = { listing_id: "lst-1", issuer_id: "iss-1", mic: "XBUL", ticker: "EXB", isin: "BG1100000007", trading_currency: "EUR" };
const period = { start: "2025-01-01", end: "2025-12-31", label: "FY2025", cumulative: true };
const TEXT = "Net interest income rose 18% to EUR 412.5 million in 2025.";

function handle(name: string, args: Json, broken: boolean): Json {
  const notFound = { error: { code: "not_found", message: `unknown ${JSON.stringify(args)}` } };
  switch (name) {
    case "describe_provider":
      return {
        protocol_version: "0.1.0", provider: { id: "mock", name: "Mock provider" },
        regions: [{ id: "test", name: "Test Region", exchanges: ["XBUL"], entitled: true }],
        capabilities: ["prices", "events"], authentication: { type: "none" },
        licence: { summary: "Fixture data for testing" }, privacy: { baseline_accepted: true, retention_days: 0 },
        limits: { max_page_size: 100 },
      };
    case "resolve":
      return { matches: [{ issuer, listings: [listing], score: 1, source: { provider: "mock", dataset: "reference", as_of: NOW, licence, origin: { kind: "as_filed" } } }] };
    case "get_issuer":
      if (args.issuer_id !== "iss-1") return notFound;
      return { issuer: { ...issuer, listings: [listing], reporting_currency: "EUR" }, source: { provider: "mock", dataset: "reference", as_of: NOW, licence, origin: { kind: "as_filed" } } };
    case "list_filings": {
      if (args.issuer_id !== "iss-1") return notFound;
      const all = [1, 2].map((n) => ({ document_id: `doc-${n}`, issuer_id: "iss-1", title: `Report ${n}`, type: "annual_report", filed_at: `2026-0${n}-01`, language: "en", source: { ...filed(), document_id: `doc-${n}` } }));
      const start = Number(args.cursor ?? 0), limit = args.limit ?? 10;
      const page = all.slice(start, start + limit);
      return { filings: page, next_cursor: start + limit < all.length ? String(start + limit) : null };
    }
    case "search_documents":
      return { passages: [{ document_id: "doc-1", text: TEXT, language: "en", score: 0.9, source: filed({ page: 41, char_start: 0, char_end: TEXT.length }) }], next_cursor: null };
    case "read_document":
      if (!String(args.document_id).startsWith("doc-")) return notFound;
      return { document: { document_id: args.document_id, title: "Annual report 2025", issuer_id: "iss-1", language: "en", pages: 120 }, text: TEXT, source: filed(args.locator ?? { page: 1 }), next_cursor: null };
    case "list_concepts":
      return { concepts: [{ concept: "ifrs-full:InterestRevenueExpense", label: "Net interest income", taxonomy: "ifrs-full", periods: ["FY2025"] }], next_cursor: null };
    case "get_facts": {
      const fact: Json = { concept: args.concepts[0], value: { value: "412.5", unit: "currency", currency: "EUR", scale: 6 }, period, consolidated: true };
      if (!broken) fact.source = filed({ page: 41, table: "Income statement", row: "Net interest income", column: "2025" });
      return { facts: [fact], next_cursor: null };
    }
    case "get_prices":
      return { listing, prices: [{ date: "2026-12-02", close: { value: "1.23", unit: "currency", currency: "EUR", scale: 0 }, price_type: "last_trade", source: { provider: "mock", dataset: "eod", as_of: NOW, licence, origin: { kind: "as_filed" } } }], next_cursor: null };
    case "get_fx":
      return { rates: [{ date: "2026-12-02", base: args.base, quote: args.quote, rate: "1.0850", source: { provider: "mock", dataset: "ecb", as_of: NOW, licence, origin: { kind: "as_filed" } } }] };
    case "list_events":
      return { events: [{ position: "7", kind: "filing", issuer_id: "iss-1", document_id: "doc-1", recorded_at: NOW, backfill: false, source: filed() }], next_cursor: "7" };
    default:
      return { error: { code: "unsupported_capability", message: `${name} not offered`, capability: "unknown" } };
  }
}

export function startMock(port = 0, broken = false): Promise<{ url: string; server: HttpServer }> {
  const offered = TOOLS.filter((t) => t.name !== "get_estimates");
  const http = createServer(async (req, res) => {
    const mcp = new Server({ name: "mock-provider", version: "0.1.0" }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: offered.map(({ name, description, annotations, inputSchema, outputSchema }) => ({ name, description, annotations, inputSchema, outputSchema })),
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
      const out = handle(request.params.name, request.params.arguments ?? {}, broken);
      if (out.error) return { isError: true, content: [{ type: "text", text: JSON.stringify(out) }], _meta: { "dev.capinaut/error": out } };
      return { structuredContent: out, content: [{ type: "text", text: JSON.stringify(out) }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); mcp.close(); });
    await mcp.connect(transport);
    let body = "";
    for await (const chunk of req) body += chunk;
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  return new Promise((resolve) => http.listen(port, "127.0.0.1", () => {
    const addr = http.address() as { port: number };
    resolve({ url: `http://127.0.0.1:${addr.port}/mcp`, server: http });
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { url } = await startMock(Number(process.argv[2] ?? 8787), process.argv.includes("--broken"));
  console.log(`mock provider at ${url}`);
}
