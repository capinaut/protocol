// The conformance checks. Each check records pass / fail / skip with a reason;
// a provider conforms when nothing fails.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { BY_CAPABILITY, CORE, TOOLS, validateError, validateOutput } from "./schemas.ts";

export type Fixtures = {
  /** Arguments for resolve that must return at least one match, e.g. {"ticker": "AAPL", "mic": "XNAS"}. */
  resolve: Record<string, string>;
  /** A query search_documents should find passages for (defaults to the issuer's name). */
  search_query?: string;
  /** FX pair for get_fx when the provider offers prices (default EUR/USD). */
  fx?: { base: string; quote: string };
};

export type Config = { url: string; headers?: Record<string, string>; fixtures: Fixtures };
export type Outcome = { check: string; status: "pass" | "fail" | "skip"; detail?: string };

type Json = Record<string, any>;
type CallResult = { ok: true; data: Json } | { ok: false; error: Json | null; raw: unknown };

export async function runSuite(config: Config): Promise<Outcome[]> {
  const results: Outcome[] = [];
  const record = (check: string, status: Outcome["status"], detail?: string) => results.push({ check, status, detail });
  const pass = (check: string, detail?: string) => record(check, "pass", detail);
  const fail = (check: string, detail: string) => record(check, "fail", detail);
  const skip = (check: string, detail: string) => record(check, "skip", detail);

  const client = new Client({ name: "capinaut-conformance", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: config.headers ?? {} },
  });
  try {
    await client.connect(transport);
    pass("connect", `protocol ${transport.protocolVersion ?? "negotiated"}`);
  } catch (e) {
    fail("connect", String(e));
    return results;
  }

  // Raw requests, so the SDK's own output-schema checks don't hide our messages.
  async function call(name: string, args: Json): Promise<CallResult> {
    const res = await client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema);
    if (res.isError) return { ok: false, error: errorOf(res), raw: res };
    if (!res.structuredContent) return { ok: false, error: null, raw: res };
    return { ok: true, data: res.structuredContent as Json };
  }

  // A call whose structured output must validate against the tool's schema.
  async function checked(check: string, name: string, args: Json): Promise<Json | null> {
    try {
      const r = await call(name, args);
      if (!r.ok) {
        fail(check, r.error ? `error ${JSON.stringify(r.error)}` : "no structuredContent in result, and no typed error in _meta");
        return null;
      }
      const problem = validateOutput(name, r.data);
      if (problem) {
        fail(check, problem);
        return null;
      }
      pass(check);
      return r.data;
    } catch (e) {
      fail(check, String(e));
      return null;
    }
  }

  // tools/list: names, annotations, schemas.
  const listed = await client.request({ method: "tools/list", params: {} }, ListToolsResultSchema);
  const tools = new Map(listed.tools.map((t) => [t.name, t]));
  const missing = CORE.filter((n) => !tools.has(n));
  missing.length ? fail("core tools listed", `missing: ${missing.join(", ")}`) : pass("core tools listed");
  for (const def of TOOLS) {
    const t = tools.get(def.name);
    if (!t) continue;
    const problems: string[] = [];
    if (!t.annotations?.readOnlyHint) problems.push("readOnlyHint not true");
    if (!t.annotations?.idempotentHint) problems.push("idempotentHint not true");
    if (!t.outputSchema) problems.push("no outputSchema");
    const required = (def.inputSchema.required as string[] | undefined) ?? [];
    const props = Object.keys((t.inputSchema?.properties as Json) ?? {});
    const lacking = Object.keys((def.inputSchema.properties as Json) ?? {}).filter((p) => !props.includes(p));
    if (lacking.length) problems.push(`inputSchema lacks ${lacking.join(", ")}`);
    const extraRequired = ((t.inputSchema?.required as string[] | undefined) ?? []).filter((r) => !required.includes(r));
    if (extraRequired.length) problems.push(`requires extra inputs ${extraRequired.join(", ")}`);
    problems.length ? fail(`tool ${def.name}`, problems.join("; ")) : pass(`tool ${def.name}`);
  }

  // describe_provider
  const described = await checked("describe_provider", "describe_provider", {});
  const capabilities: string[] = described?.capabilities ?? [];
  if (described && !String(described.protocol_version).startsWith("0.")) {
    fail("protocol_version", `expected 0.x, got ${described.protocol_version}`);
  }
  for (const [cap, names] of Object.entries(BY_CAPABILITY)) {
    if (!capabilities.includes(cap)) continue;
    const absent = names.filter((n) => !tools.has(n));
    absent.length ? fail(`capability ${cap} tools`, `declared but missing: ${absent.join(", ")}`) : pass(`capability ${cap} tools`);
  }
  for (const [cap, names] of Object.entries(BY_CAPABILITY)) {
    if (capabilities.includes(cap)) continue;
    for (const name of names.filter((n) => tools.has(n))) {
      const r = await call(name, minimalArgs(name, config));
      if (!r.ok && r.error?.error?.code === "unsupported_capability") pass(`undeclared ${name} refused`);
      else fail(`undeclared ${name} refused`, "listed without declaring its capability, and did not return unsupported_capability");
    }
  }

  // resolve -> issuer
  const resolved = await checked("resolve (fixture)", "resolve", config.fixtures.resolve);
  const match = resolved?.matches?.[0];
  if (resolved && !match) fail("resolve finds the fixture", "no matches");
  if (!match) {
    skip("issuer checks", "nothing resolved");
    await client.close();
    return results;
  }
  const issuerId: string = match.issuer.issuer_id;
  const listing = match.listings?.[0];

  await checked("get_issuer", "get_issuer", { issuer_id: issuerId });

  // filings -> read_document, paging
  const filings = await checked("list_filings", "list_filings", { issuer_id: issuerId, limit: 3 });
  const firstFiling = filings?.filings?.[0];
  if (filings && !firstFiling) skip("read_document", "issuer has no filings");
  if (firstFiling) {
    const doc = await checked("read_document (from start)", "read_document", { document_id: firstFiling.document_id, max_chars: 4000 });
    if (doc && !doc.text) fail("read_document returns text", "empty text");
  }
  const page1 = await checked("list_filings paging (page 1)", "list_filings", { issuer_id: issuerId, limit: 1 });
  if (page1?.next_cursor) {
    const page2 = await checked("list_filings paging (page 2)", "list_filings", { issuer_id: issuerId, limit: 1, cursor: page1.next_cursor });
    if (page2?.filings?.[0] && page2.filings[0].document_id === page1.filings[0]?.document_id) {
      fail("paging advances", "page 2 repeats page 1");
    }
  }

  // search -> read the cited spot
  const query = config.fixtures.search_query ?? match.issuer.name;
  const search = await checked("search_documents", "search_documents", { query, issuer_id: issuerId, limit: 3 });
  const passage = search?.passages?.[0];
  if (search && !passage) skip("read_document (cited spot)", `no passages for "${query}"`);
  if (passage) {
    if (!passage.source.locator) fail("passage has a locator", "search passage source has no locator");
    else {
      const spot = await checked("read_document (cited spot)", "read_document", {
        document_id: passage.document_id,
        locator: passage.source.locator,
        max_chars: 4000,
      });
      if (spot && !spot.text) fail("cited spot returns text", "empty text");
    }
  }

  // concepts -> facts
  const concepts = await checked("list_concepts", "list_concepts", { issuer_id: issuerId, limit: 20 });
  const concept = concepts?.concepts?.[0]?.concept;
  if (concepts && !concept) skip("get_facts", "issuer has no concepts");
  if (concept) await checked("get_facts", "get_facts", { issuer_id: issuerId, concepts: [concept], limit: 10 });

  // typed errors
  try {
    const r = await call("get_issuer", { issuer_id: "capinaut-conformance-does-not-exist" });
    if (r.ok) fail("not_found error", "unknown issuer_id returned a result");
    else if (!r.error) fail("not_found error", 'error result has no _meta["dev.capinaut/error"]');
    else {
      const problem = validateError(r.error);
      if (problem) fail("not_found error", problem);
      else if (r.error.error.code !== "not_found") fail("not_found error", `code ${r.error.error.code}`);
      else pass("not_found error");
    }
  } catch (e) {
    fail("not_found error", String(e));
  }

  // optional capabilities
  if (capabilities.includes("prices")) {
    if (!listing) skip("get_prices", "resolved issuer has no listing");
    else await checked("get_prices", "get_prices", { listing_id: listing.listing_id, limit: 10 });
    const fx = config.fixtures.fx ?? { base: "EUR", quote: "USD" };
    await checked("get_fx", "get_fx", { ...fx });
  }
  if (capabilities.includes("estimates")) {
    await checked("get_estimates", "get_estimates", { issuer_id: issuerId, limit: 10 });
  }
  if (capabilities.includes("events")) {
    const region = described?.regions?.find((r: Json) => r.entitled !== false)?.id ?? described?.regions?.[0]?.id;
    const first = await checked("list_events (from now)", "list_events", { region, limit: 5 });
    if (first) {
      if (typeof first.next_cursor !== "string") fail("list_events cursor", "next_cursor missing");
      else await checked("list_events (resume)", "list_events", { region, cursor: first.next_cursor, limit: 5 });
    }
  }

  await client.close();
  return results;
}

// The typed error lives in _meta["dev.capinaut/error"]; structuredContent on an
// error result breaks standard MCP clients, so it is a failure in itself.
function errorOf(res: Json): Json | null {
  if (res.structuredContent) return { invalid: "error result carries structuredContent" };
  return (res._meta?.["dev.capinaut/error"] as Json) ?? null;
}

function minimalArgs(name: string, config: Config): Json {
  switch (name) {
    case "get_prices":
      return { listing_id: "capinaut-conformance" };
    case "get_fx":
      return config.fixtures.fx ?? { base: "EUR", quote: "USD" };
    case "get_estimates":
      return { issuer_id: "capinaut-conformance" };
    case "list_events":
      return { region: "capinaut-conformance" };
    default:
      return {};
  }
}
