import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const systems = ["claude", "codex", "grok", "antigravity", "pi"] as const;
export type System = (typeof systems)[number];
export const conformanceUnits = ["engine", "claude", "codex", "grok", "antigravity"] as const;
export const claimId =
  /^(CC|CX|GK|AG|PI)-[1-9]\d*$|^X-[1-9]\d*@(claude|codex|grok|antigravity|pi)$/;
const candidateId = /^[A-Z]{1,2}-\d+(?:@[a-z]+)?$/;
const prefixSystem: Record<string, System> = {
  CC: "claude",
  CX: "codex",
  GK: "grok",
  AG: "antigravity",
  PI: "pi",
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = { [key: string]: Json };

export function systemOf(id: string): System | undefined {
  const at = id.indexOf("@");
  if (at >= 0) return systems.find((system) => system === id.slice(at + 1));
  return prefixSystem[id.slice(0, id.indexOf("-"))];
}

const metadata = new Set(["$schema", "$id", "title", "description", "$defs"]);
const keywords = new Set([
  "type",
  "const",
  "enum",
  "pattern",
  "minLength",
  "maxLength",
  "required",
  "properties",
  "additionalProperties",
  "propertyNames",
  "minProperties",
  "items",
  "minItems",
  "oneOf",
  "allOf",
  "if",
  "then",
  "else",
  "$ref",
]);

function isObject(value: Json | undefined): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeMatches(type: Json, value: Json): boolean {
  switch (type) {
    case "object":
      return isObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number";
    default:
      throw new Error(`unsupported schema type ${JSON.stringify(type)}`);
  }
}

export function validate(root: Schema, value: Json, label: string): string[] {
  const errors: string[] = [];
  const resolve = (ref: string): Schema => {
    const match = /^#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(ref);
    const defs = root.$defs;
    const target = match && isObject(defs) ? defs[match[1] ?? ""] : undefined;
    if (!isObject(target)) throw new Error(`unresolvable $ref ${ref}`);
    return target;
  };
  const walk = (schema: Schema, node: Json, path: string, out: string[]): void => {
    for (const key of Object.keys(schema))
      if (!keywords.has(key) && !metadata.has(key))
        throw new Error(`unsupported schema keyword ${key}`);
    if (typeof schema.$ref === "string") walk(resolve(schema.$ref), node, path, out);
    if (schema.type !== undefined && !typeMatches(schema.type, node)) {
      out.push(`${path}: expected ${String(schema.type)}`);
      return;
    }
    if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(node))
      out.push(`${path}: expected ${JSON.stringify(schema.const)}`);
    if (
      Array.isArray(schema.enum) &&
      !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(node))
    )
      out.push(`${path}: expected one of ${JSON.stringify(schema.enum)}`);
    if (typeof node === "string") {
      const length = [...node].length;
      if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(node))
        out.push(`${path}: does not match ${schema.pattern}`);
      if (typeof schema.minLength === "number" && length < schema.minLength)
        out.push(`${path}: shorter than ${schema.minLength}`);
      if (typeof schema.maxLength === "number" && length > schema.maxLength)
        out.push(`${path}: longer than ${schema.maxLength}`);
    }
    if (Array.isArray(node)) {
      if (typeof schema.minItems === "number" && node.length < schema.minItems)
        out.push(`${path}: fewer than ${schema.minItems} items`);
      if (isObject(schema.items)) {
        const items = schema.items;
        node.forEach((item, index) => {
          walk(items, item, `${path}[${index}]`, out);
        });
      }
    }
    if (isObject(node)) {
      const keys = Object.keys(node);
      if (typeof schema.minProperties === "number" && keys.length < schema.minProperties)
        out.push(`${path}: fewer than ${schema.minProperties} properties`);
      if (Array.isArray(schema.required))
        for (const key of schema.required)
          if (typeof key === "string" && !(key in node)) out.push(`${path}: missing ${key}`);
      const properties = isObject(schema.properties) ? schema.properties : {};
      for (const key of keys) {
        const child = `${path}.${key}`;
        if (isObject(schema.propertyNames)) walk(schema.propertyNames, key, `${child} (name)`, out);
        const property = properties[key];
        const childValue = node[key] as Json;
        if (isObject(property)) walk(property, childValue, child, out);
        else if (schema.additionalProperties === false) out.push(`${child}: not allowed`);
        else if (isObject(schema.additionalProperties))
          walk(schema.additionalProperties, childValue, child, out);
      }
    }
    if (Array.isArray(schema.allOf))
      for (const part of schema.allOf) if (isObject(part)) walk(part, node, path, out);
    if (isObject(schema.if)) {
      const probe: string[] = [];
      walk(schema.if, node, path, probe);
      const branch = probe.length === 0 ? schema.then : schema.else;
      if (isObject(branch)) walk(branch, node, path, out);
    }
    if (Array.isArray(schema.oneOf)) {
      const attempts = schema.oneOf.filter(isObject).map((part) => {
        const found: string[] = [];
        walk(part, node, path, found);
        return { part, found };
      });
      const passing = attempts.filter((attempt) => attempt.found.length === 0);
      if (passing.length !== 1) {
        const named = attempts.find((attempt) => {
          const target =
            typeof attempt.part.$ref === "string" ? resolve(attempt.part.$ref) : attempt.part;
          const properties = isObject(target.properties) ? target.properties : {};
          return Object.entries(properties).some(([key, property]) => {
            if (!isObject(property) || !isObject(node) || !(key in node)) return false;
            const options = Array.isArray(property.enum) ? property.enum : [property.const];
            return "const" in property || Array.isArray(property.enum)
              ? options.includes(node[key] as Json)
              : false;
          });
        });
        if (named && passing.length === 0) out.push(...named.found);
        else out.push(`${path}: matches ${passing.length} of the alternatives, expected exactly 1`);
      }
    }
  };
  walk(root, value, label, errors);
  return errors;
}

export interface Evidence {
  artifact: string;
  file?: string;
  view?: string;
  locator: string;
  quote: string;
}
export interface Claim {
  id: string;
  claim: string;
  status: "supported" | "partial" | "unknown";
  evidence: Evidence[];
  limits: string;
  verification: "test" | "ledger";
  reviewedAt: string;
}
export interface GitArtifact {
  kind: "git";
  repo: string;
  revision: string;
  tag?: string;
  files: Record<string, string>;
  watch: { track: "latest-release"; tagPattern: string } | { track: "branch"; branch: string };
  reviewedAt: string;
  reviewNote: string;
}
export interface NpmArtifact {
  kind: "npm";
  package: string;
  version: string;
  integrity: string;
  files: Record<string, string>;
  reviewedAt: string;
  reviewNote: string;
}
export interface DocsArtifact {
  kind: "docs";
  url: string;
  retrieved: string;
  normalization: "markdown-v1";
  sha256: string;
  reviewedAt: string;
  reviewNote: string;
}
export interface BinaryArtifact {
  kind: "binary";
  name: string;
  version: string;
  platform: string;
  url: string;
  member?: string;
  sha256: string;
  signer?: string;
  watch: { versionUrl: string; pattern: string };
  reviewedAt: string;
  reviewNote: string;
}
export interface LocalArtifact {
  kind: "local";
  package: string;
  pin: readonly string[];
  artifact: string;
  reviewedAt: string;
  reviewNote: string;
}
export interface CaptureArtifact {
  kind: "capture";
  binary: string;
  version: string;
  captured: string;
  script: string;
  files: Record<string, string>;
  reviewedAt: string;
  reviewNote: string;
}
export interface InstalledArtifact {
  kind: "installed";
  binary: string;
  version: string;
  root: string;
  files: Record<string, string>;
  reviewedAt: string;
  reviewNote: string;
}
export type Artifact =
  | GitArtifact
  | NpmArtifact
  | DocsArtifact
  | BinaryArtifact
  | LocalArtifact
  | CaptureArtifact
  | InstalledArtifact;

function listsFiles(
  artifact: Artifact,
): artifact is GitArtifact | NpmArtifact | CaptureArtifact | InstalledArtifact {
  return (
    artifact.kind === "git" ||
    artifact.kind === "npm" ||
    artifact.kind === "capture" ||
    artifact.kind === "installed"
  );
}
export interface Ledger {
  system: System;
  artifacts: Record<string, Artifact>;
  claims: Claim[];
}

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, "utf8")) as Json;
}

export function checkLedger(schema: Schema, value: Json, system: System): string[] {
  const label = `evidence/${system}.json`;
  const failures = validate(schema, value, label);
  if (failures.length > 0) return failures;
  const ledger = value as unknown as Ledger;
  if (ledger.system !== system) failures.push(`${label}: system is ${ledger.system}`);
  const cited = new Map<string, Set<string>>();
  for (const claim of ledger.claims) {
    if (systemOf(claim.id) !== system)
      failures.push(`${label}: ${claim.id} belongs to another system`);
    for (const item of claim.evidence) {
      const artifact = ledger.artifacts[item.artifact];
      const where = `${label}: ${claim.id} cites ${item.artifact}`;
      if (!artifact) {
        failures.push(`${where}, an unknown artifact`);
        continue;
      }
      if (artifact.kind === "local") failures.push(`${where}, a local pin`);
      const files = listsFiles(artifact) ? artifact.files : null;
      if (files) {
        if (item.file === undefined) failures.push(`${where} without a file`);
        else if (!(item.file in files)) failures.push(`${where} file ${item.file}, not listed`);
      } else if (item.file !== undefined) failures.push(`${where} with a file`);
      if (item.view !== undefined && artifact.kind !== "binary")
        failures.push(`${where} with a view, which only binaries have`);
      const used = cited.get(item.artifact) ?? new Set<string>();
      if (item.file !== undefined) used.add(item.file);
      cited.set(item.artifact, used);
    }
  }
  for (const [name, artifact] of Object.entries(ledger.artifacts)) {
    if (artifact.kind === "local") {
      const target = ledger.artifacts[artifact.artifact];
      if (target?.kind !== "npm" || target.package !== artifact.package)
        failures.push(`${label}: ${name} must name an npm artifact of ${artifact.package}`);
      continue;
    }
    if (artifact.kind === "capture" || artifact.kind === "installed") {
      const bound = ledger.artifacts[artifact.binary];
      if (bound?.kind !== "binary" || bound.version !== artifact.version)
        failures.push(
          `${label}: ${name} must name a binary artifact at its version ${artifact.version}`,
        );
    }
    const used = cited.get(name);
    if (!used) failures.push(`${label}: ${name} is cited by no claim`);
    if (listsFiles(artifact))
      for (const file of Object.keys(artifact.files))
        if (!used?.has(file)) failures.push(`${label}: ${name} file ${file} is cited by no claim`);
  }
  return failures;
}

export function checkCaptures(root: string, ledger: Ledger): string[] {
  const label = `evidence/${ledger.system}.json`;
  const failures: string[] = [];
  const texts = new Map<string, string>();
  for (const [name, artifact] of Object.entries(ledger.artifacts)) {
    if (artifact.kind !== "capture") continue;
    const dir = join(root, "evidence", "captures", name);
    const present = existsSync(dir) ? readdirSync(dir).sort() : [];
    for (const file of present)
      if (!(file in artifact.files))
        failures.push(`${label}: ${name} does not list evidence/captures/${name}/${file}`);
    for (const [file, sha] of Object.entries(artifact.files)) {
      const path = join(dir, file);
      if (!existsSync(path)) {
        failures.push(`${label}: ${name} file ${file} is missing from evidence/captures/${name}`);
        continue;
      }
      const text = readFileSync(path, "utf8");
      if (createHash("sha256").update(text).digest("hex") !== sha)
        failures.push(`${label}: ${name} file ${file} does not have its recorded sha256`);
      texts.set(`${name}/${file}`, text);
    }
  }
  for (const claim of ledger.claims)
    for (const item of claim.evidence) {
      const text = texts.get(`${item.artifact}/${item.file}`);
      if (text !== undefined && !text.includes(item.quote))
        failures.push(
          `${label}: ${claim.id} quotes ${item.artifact} ${item.file} text it does not hold`,
        );
    }
  return failures;
}

export function loadLedgers(root: string): { ledgers: Ledger[]; failures: string[] } {
  const failures: string[] = [];
  const ledgers: Ledger[] = [];
  let schema: Schema;
  try {
    schema = readJson(join(root, "evidence", "ledger.schema.json")) as Schema;
  } catch (error) {
    return { ledgers, failures: [`evidence/ledger.schema.json: ${String(error)}`] };
  }
  const seen = new Set<string>();
  for (const system of systems) {
    let value: Json;
    try {
      value = readJson(join(root, "evidence", `${system}.json`));
    } catch (error) {
      failures.push(`evidence/${system}.json: ${String(error)}`);
      continue;
    }
    const found = checkLedger(schema, value, system);
    failures.push(...found);
    if (found.length > 0) continue;
    const ledger = value as unknown as Ledger;
    failures.push(...checkCaptures(root, ledger));
    for (const claim of ledger.claims) {
      if (seen.has(claim.id)) failures.push(`evidence/${system}.json: ${claim.id} is duplicated`);
      seen.add(claim.id);
    }
    ledgers.push(ledger);
  }
  return { ledgers, failures };
}

function walkFiles(dir: string, accept: (path: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walkFiles(path, accept));
    else if (accept(path)) out.push(path);
  }
  return out;
}

export function titleIds(title: string): string[] {
  const colon = title.indexOf(":");
  if (colon < 0) return [];
  const tokens = title.slice(0, colon).trim().split(/\s+/);
  return tokens.every((token) => candidateId.test(token)) ? tokens : [];
}

export function testTitles(source: string): string[] {
  const titles: string[] = [];
  const call =
    /(?:^|[^\w$])(?:test|it|describe)(?:\.(?:only|skip|todo))?\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const match of source.matchAll(call)) titles.push(match[2] ?? "");
  return titles;
}

export function checkTarget(profile: string, ledger: Ledger, label: string): string[] {
  const block = /export const target = \{([\s\S]*?)\}/.exec(profile)?.[1];
  if (block === undefined) return [`${label}: no exported target`];
  const field = (name: string) => new RegExp(`\\b${name}: "([^"]*)"`).exec(block)?.[1];
  const failures: string[] = [];
  const artifacts = Object.values(ledger.artifacts);
  const version = field("version") ?? "";
  const reviewed = artifacts.flatMap((artifact) =>
    artifact.kind === "git"
      ? [artifact.revision]
      : artifact.kind === "binary" || artifact.kind === "npm"
        ? [artifact.version]
        : [],
  );
  if (!reviewed.some((value) => version.includes(value)))
    failures.push(
      `${label}: target version "${version}" names no reviewed artifact (${reviewed.join(", ")})`,
    );
  const dates = artifacts.flatMap((artifact) =>
    artifact.kind === "docs" ? [artifact.retrieved] : [],
  );
  const latest = dates.sort().at(-1);
  const retrieved = field("docsRetrieved");
  if (retrieved !== latest)
    failures.push(
      `${label}: target docsRetrieved is ${retrieved ?? "absent"}, the ledger's latest docs retrieval is ${latest ?? "absent"}`,
    );
  return failures;
}

function checkFull(root: string, ledgers: Ledger[]): string[] {
  const failures: string[] = [];
  const claims = new Map<string, Claim>();
  for (const ledger of ledgers) for (const claim of ledger.claims) claims.set(claim.id, claim);
  let schema: Schema;
  try {
    schema = readJson(join(root, "evidence", "conformance.schema.json")) as Schema;
  } catch (error) {
    return [`evidence/conformance.schema.json: ${String(error)}`];
  }
  const owner = new Map<string, string>();
  for (const unit of conformanceUnits) {
    const label = `evidence/conformance/${unit}.json`;
    let value: Json;
    try {
      value = readJson(join(root, label));
    } catch (error) {
      failures.push(`${label}: ${String(error)}`);
      continue;
    }
    const found = validate(schema, value, label);
    failures.push(...found);
    if (found.length > 0 || !isObject(value)) continue;
    for (const [id, entry] of Object.entries(value)) {
      if (!claims.has(id)) failures.push(`${label}: ${id} is not a ledger claim`);
      const expected = systemOf(id) === "pi" ? "engine" : systemOf(id);
      if (expected !== unit)
        failures.push(`${label}: ${id} belongs in conformance/${expected}.json`);
      const previous = owner.get(id);
      if (previous) failures.push(`${label}: ${id} already has an entry in ${previous}`);
      owner.set(id, label);
      const sites = isObject(entry) && Array.isArray(entry.sites) ? entry.sites : [];
      for (const site of sites) {
        if (!isObject(site) || typeof site.file !== "string" || typeof site.symbol !== "string")
          continue;
        const path = join(root, site.file);
        if (!existsSync(path)) {
          failures.push(`${label}: ${id} site ${site.file} does not exist`);
          continue;
        }
        const declaration = new RegExp(
          `(export )?(async )?(function|const|let|class|interface|type) ${site.symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
        );
        if (!declaration.test(readFileSync(path, "utf8")))
          failures.push(`${label}: ${id} site ${site.file} does not declare ${site.symbol}`);
      }
    }
  }
  for (const id of claims.keys())
    if (!owner.has(id)) failures.push(`${id} has no conformance entry`);

  for (const ledger of ledgers) {
    const profile = join(root, "src", "harnesses", ledger.system, "profile.ts");
    if (existsSync(profile))
      failures.push(...checkTarget(readFileSync(profile, "utf8"), ledger, relative(root, profile)));
  }

  const tested = new Set<string>();
  const testFiles = [
    ...walkFiles(join(root, "tests"), (path) => path.endsWith(".test.ts")),
    ...walkFiles(join(root, "scripts"), (path) => path.endsWith(".test.ts")),
  ];
  for (const path of testFiles) {
    for (const title of testTitles(readFileSync(path, "utf8")))
      for (const id of titleIds(title)) {
        if (claims.has(id)) tested.add(id);
        else failures.push(`${relative(root, path)}: test "${title}" names unknown id ${id}`);
      }
  }
  const mutants = join(root, "tests", "sensitivity", "mutants.ts");
  if (existsSync(mutants)) {
    for (const list of readFileSync(mutants, "utf8").matchAll(/claims:\s*\[([^\]]*)\]/g))
      for (const id of (list[1] ?? "").matchAll(/["'`]([^"'`]+)["'`]/g))
        if (!claims.has(id[1] ?? ""))
          failures.push(`tests/sensitivity/mutants.ts names unknown id ${id[1]}`);
  }
  for (const claim of claims.values())
    if (claim.verification === "test" && !tested.has(claim.id))
      failures.push(`${claim.id} has verification "test" but no test title names it`);
  return failures;
}

function main(): void {
  const args = process.argv.slice(2);
  if (!args.every((arg) => arg === "--ledger-only")) {
    console.error("Usage: node scripts/check-evidence.ts [--ledger-only]");
    process.exit(2);
  }
  const root = process.cwd();
  const { ledgers, failures } = loadLedgers(root);
  if (failures.length === 0 && !args.includes("--ledger-only"))
    failures.push(...checkFull(root, ledgers));
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
  }
  const count = ledgers.reduce((sum, ledger) => sum + ledger.claims.length, 0);
  console.log(`Evidence checks passed (${count} claims${args.length > 0 ? ", ledger only" : ""}).`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) main();
