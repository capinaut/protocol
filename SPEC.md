# Capinaut Data Provider Protocol

**Version 0.1.0 (draft).** Status: draft for the first implementations (CEEWire, Capinaut EDGAR). Breaking changes are still possible before 1.0.0.

The key words MUST, SHOULD and MAY are used as in RFC 2119.

A **Data Provider** is one MCP server that serves company data for one or more **Regions** under this contract. Any MCP client can use it directly: a harness such as Claude Code or Codex, an MCP connector, or the Capinaut workspace's gateway. The contract exists so that every fact, passage and price an agent cites can be traced back to its source, whatever vendor it came from.

Machine-readable schemas live in [`schemas/`](schemas/): [`common.json`](schemas/common.json) for shared definitions and one file per tool in [`schemas/tools/`](schemas/tools/). Each tool file has an `input` and an `output` schema. Where this document and the schemas disagree, the schemas win, and the disagreement is a bug.

## 1. Transport

- Providers MUST speak MCP over **Streamable HTTP** and MUST work **statelessly**: no tool may depend on an earlier call in the same session. (The protocol targets MCP `2026-07-28`; providers SHOULD also accept earlier protocol versions their SDK supports.)
- Providers MUST expose each tool with the name given here, an `inputSchema` equal to the tool's `input` schema (or a compatible superset), and an `outputSchema` equal to its `output` schema.
- Every tool MUST be annotated `readOnlyHint: true` and `idempotentHint: true`.
- Successful results MUST carry the output as `structuredContent`, and SHOULD repeat it as a JSON text block in `content` for clients that ignore structured content.
- Providers MAY add tools of their own. They MUST NOT reuse a name defined here for a different purpose.

## 2. Entities and identifiers

| Entity | What it is | Owns | Shared keys |
|---|---|---|---|
| **Issuer** | The company | Filings, financial facts | LEI |
| **Listing** | One security on one exchange | Prices | ISIN; MIC + local ticker |

- `issuer_id` and `listing_id` are provider-scoped, opaque and stable. Clients MUST NOT parse them.
- Every result that names an Issuer or Listing echoes the identifiers the provider knows (`IssuerRef`, `ListingRef`, `Identifiers`), so a client can match the same company across providers. Provider-specific ids (CIK, MKK id, …) go in `identifiers.provider_ids`.

## 3. Tools

### 3.1 Core

Every conforming provider MUST implement these eight tools.

| Tool | Input (required in bold) | Output |
|---|---|---|
| `describe_provider` | none | Protocol version, provider, Regions (with `entitled` for this caller), capabilities, authentication, licence, privacy declaration, limits |
| `resolve` | `query`, `lei`, `isin`, `mic`, `ticker`, `limit` | `matches[]`: Issuer, its Listings, score, source |
| `get_issuer` | **`issuer_id`** | Issuer details with Listings, source |
| `list_filings` | **`issuer_id`**, `from`, `to`, `types`, `language`, paging | `filings[]`, newest first, each with a source |
| `search_documents` | **`query`**, `issuer_id`, `document_ids`, `from`, `to`, `language`, paging | `passages[]`, each with a source whose locator points to the exact spot |
| `read_document` | **`document_id`**, `locator`, `cursor`, `max_chars` | Document metadata, `text`, optional translation, source, `next_cursor` |
| `list_concepts` | **`issuer_id`**, `query`, `period_from`, `period_to`, paging | `concepts[]` with available periods |
| `get_facts` | **`issuer_id`**, **`concepts`**, `period_from`, `period_to`, `consolidated`, paging | `facts[]`: value, period, dimensions, source |

`read_document(document_id, locator)` MUST return the text at the cited spot, so a client can open any passage a source block points to. Without a locator it returns the document from the start, page by page, using `next_cursor`.

### 3.2 Optional capabilities

A provider declares the capabilities it offers in `describe_provider.capabilities`. A provider MUST answer a call to a tool of an undeclared capability with the error `unsupported_capability`, or MUST NOT list that tool.

| Capability | Tools |
|---|---|
| `prices` | `get_prices` (end of day for one Listing, in its trading currency), `get_fx` |
| `estimates` | `get_estimates` |
| `events` | `list_events` |
| `screening` | `screen` (reserved; schema to come in a minor version) |
| `statements` | standardised statements (reserved; every figure has origin `computed`, pointing to the as-reported facts it maps from) |

## 4. The source block

Every fact, passage, price, rate, filing and resolution match MUST carry a `source` block ([`Source`](schemas/common.json)):

| Field | Required | Content |
|---|---|---|
| `provider` | yes | The provider's id |
| `document_id` / `url` / `dataset` | at least one | The document, its public URL, or for feed data with no document (prices, FX) a dataset name |
| `locator` | when the element comes from a document | Page, section, table, row, column, cell, character range, chunk: the finest available |
| `filed_at`, `period` | when known | Filing or publication date; the period the value covers |
| `as_of` | yes | When the provider last confirmed the value |
| `licence` | yes | Licence name and `redistribution`: `allowed`, `restricted`, `not_licensed` or `unknown` |
| `origin` | yes | How the element was produced (below) |

**Origin** (`origin.kind`):

| Kind | Meaning | Also required |
|---|---|---|
| `as_filed` | Exactly as the issuer filed it (e.g. an XBRL fact, original text) | none |
| `extracted` | Taken from a filing by a parser or model (e.g. a figure read from a PDF table) | `method` (model or parser name); the locator SHOULD point to the cell |
| `computed` | Calculated from other values (ratios, conversions, summaries) | `method`, `inputs[]` (what it was computed from) |
| `translated` | A translation of original text | `method` (model name or `human`), `from_language`, `to_language` |

A model-written summary of a filing MUST NOT be presented as filing text; its origin is `computed` (or `translated` when it is a translation).

## 5. Conventions

- **Values** ([`Value`](schemas/common.json)) carry the number as a decimal string, a `unit`, a `scale` (power of ten as reported) and, for money, an ISO 4217 `currency`.
- **Periods** carry start and end dates, a label (`FY2025`, `Q3 2025`, `9M 2025`) and `cumulative`; balances set `instant`.
- **No silent changes.** Values come in the reported currency and scale. Providers MUST NOT convert, annualise or restate. Conversion happens only through `get_fx`, and the converted figure is `computed`.
- **Language.** Original text keeps its language. A translation is returned alongside the original, with its own source block of origin `translated`.
- **Paging.** List tools take `cursor` and `limit` and return `next_cursor` (`null` when done). A provider MAY cap `limit` and SHOULD declare the cap in `describe_provider.limits`.
- **Usage.** Any result MAY include `usage` (`remaining`, `unit`, `reset_at`) so callers can show the caller's remaining budget.

## 6. Access and errors

- A provider declares its authentication in `describe_provider.authentication`: `none`, `api_key` (sent as `Authorization: Bearer <key>`) or `oauth2` (OAuth 2.1).
- There is **one tool list for everyone**. Region access is checked inside each call. `describe_provider` itself MUST be callable without entitlement.
- Errors are tool results with `isError: true`. The typed error, matching [`Error`](schemas/common.json), goes in the result's `_meta["dev.capinaut/error"]`, and the same JSON as the result's text content, so models can read it. Error results MUST NOT carry `structuredContent`: standard MCP clients validate any structured content against the tool's success `outputSchema`, even on errors.

| Code | Meaning | Also carries |
|---|---|---|
| `not_entitled` | The call reaches outside the caller's Regions | `region`, `subscribe_url` |
| `not_found` | No such Issuer, Listing, document or concept | none |
| `unsupported_capability` | The provider doesn't offer that optional capability | `capability` |
| `rate_limited` | The caller's budget or rate is exhausted | `retry_after_seconds` |
| `invalid_argument` | The input is malformed or inconsistent | none |
| `internal` | Anything else on the provider's side | none |

Clients SHOULD show errors to the user as they are, and MUST NOT fall back silently to another source.

## 7. Events

- `list_events(region, cursor)` returns the Region's Event stream in order. `position` is opaque and strictly increasing within the Region. `next_cursor` is always present, so a client can store it and resume.
- Without a cursor, the stream starts **from now**. Historical loads are marked `backfill: true`.
- The stream is per Region, not per subscriber. Clients filter against their own Coverage locally, so **the provider never learns what a user follows**. Price-level alerts are computed by the client from prices, never by the provider.

## 8. Privacy

`describe_provider.privacy` declares logging, retention and use. Every conforming provider accepts the **baseline**, declared as `baseline_accepted: true`: queries are used only to serve and bill the caller, and are never sold, shared or used for training.

## 9. Versioning and conformance

- `protocol_version` follows semantic versioning. New tools, capabilities and optional fields are minor versions. Changing or removing anything in the core is a major version.
- A provider is **conforming** when it passes the suite in [`conformance/`](conformance/) for its declared capabilities. A conforming provider may describe itself as "Capinaut-compatible".
- Changes go through public RFCs in this repository's discussions, with a comment period. Authors of independent conforming providers get a vote.
