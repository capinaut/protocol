// Validators for every tool's output and for the Error shape, built from the
// bundled tool definitions (the same schemas a provider serves in tools/list).
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { ValidateFunction } from "ajv";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;
const bundled = new URL("../../bundled/", import.meta.url);

export type ToolDef = {
  name: string;
  description: string;
  annotations: Record<string, boolean>;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  _meta: { "dev.capinaut/protocol": { version: string; core: boolean; capability?: string } };
};

export const TOOLS: ToolDef[] = JSON.parse(readFileSync(new URL("tools.json", bundled), "utf8"));
export const CORE = TOOLS.filter((t) => t._meta["dev.capinaut/protocol"].core).map((t) => t.name);
export const BY_CAPABILITY: Record<string, string[]> = {};
for (const t of TOOLS) {
  const cap = t._meta["dev.capinaut/protocol"].capability;
  if (cap) (BY_CAPABILITY[cap] ??= []).push(t.name);
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);

const outputValidators = new Map<string, ValidateFunction>(
  TOOLS.map((t) => [t.name, ajv.compile(t.outputSchema)]),
);
const errorValidator = ajv.compile(JSON.parse(readFileSync(new URL("error.json", bundled), "utf8")));

function explain(v: ValidateFunction): string {
  return (v.errors ?? [])
    .slice(0, 5)
    .map((e) => `${e.instancePath || "/"} ${e.message}${e.params && "missingProperty" in e.params ? ` (${(e.params as { missingProperty: string }).missingProperty})` : ""}`)
    .join("; ");
}

export function validateOutput(tool: string, data: unknown): string | null {
  const v = outputValidators.get(tool);
  if (!v) return `no schema for ${tool}`;
  return v(data) ? null : explain(v);
}

export function validateError(data: unknown): string | null {
  return errorValidator(data) ? null : explain(errorValidator);
}
