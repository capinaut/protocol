// Builds bundled/tools.json: the exact MCP tool definitions a provider serves in
// tools/list (name, description, annotations, self-contained inputSchema and
// outputSchema). MCP clients can't follow $refs to other files, so every
// referenced definition is inlined under the schema's own $defs.
//   node scripts/bundle.mjs
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";

const root = new URL("../schemas/", import.meta.url);
const common = JSON.parse(readFileSync(new URL("common.json", root)));
const REF = /^(?:\.\.\/)?common\.json#\/\$defs\/(\w+)$/;

function rewrite(node, used) {
  if (Array.isArray(node)) return node.map((n) => rewrite(n, used));
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string" && REF.test(v)) {
        const name = v.match(REF)[1];
        used.add(name);
        out.$ref = `#/$defs/${name}`;
      } else out[k] = rewrite(v, used);
    }
    return out;
  }
  return node;
}

function bundle(schema) {
  const used = new Set();
  const body = rewrite(schema, used);
  const defs = {};
  const queue = [...used];
  while (queue.length) {
    const name = queue.pop();
    if (defs[name]) continue;
    const more = new Set();
    defs[name] = rewrite(common.$defs[name], more);
    for (const m of more) if (!defs[m]) queue.push(m);
  }
  return Object.keys(defs).length ? { ...body, $defs: Object.fromEntries(Object.entries(defs).sort()) } : body;
}

const tools = readdirSync(new URL("tools/", root))
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(new URL(`tools/${f}`, root))))
  .map((t) => ({
    name: t.title,
    description: t.description,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: bundle(t.input),
    outputSchema: bundle(t.output),
    _meta: { "dev.capinaut/protocol": { version: "0.1.0", ...t["x-capinaut"] } },
  }));

mkdirSync(new URL("../bundled/", import.meta.url), { recursive: true });
writeFileSync(new URL("../bundled/tools.json", import.meta.url), JSON.stringify(tools, null, 2) + "\n");
writeFileSync(new URL("../bundled/error.json", import.meta.url), JSON.stringify(bundle({ $ref: "common.json#/$defs/Error" }), null, 2) + "\n");
console.log(`bundled ${tools.length} tools`);
