import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isFile, isWithin, realOrResolved } from "../../shared.js";
import { readFrontmatter } from "../common/frontmatter.js";
import { globMatcher } from "../common/glob.js";
import type {
  Diagnostic,
  Discovery,
  DiscoveryContext,
  Parsers,
  RuleSource,
  RuleTrigger,
  Scope,
} from "../types.js";
import {
  antigravityHome,
  personalAgentsDir,
  projectLevels,
  repoRoot,
  workingDir,
} from "./paths.js";
import { CONTEXT, CUSTOMIZATION, DECLINED, HOME, RULES } from "./profile.js";

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "antigravity", kind, path, subject, message };
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

const PLAIN_DESCRIPTION = /^(description:[ \t]*)([^\s'"|>[{&*!#].*?)[ \t]*$/;

/**
 * Quotes a single-line plain `description` value holding `: ` (which strict YAML rejects), as
 * Antigravity normalizes the description line before decoding.
 */
export function normalizeDescriptionLine(text: string): string {
  const lines = text.split("\n");
  if (lines[0]?.replace(/\r$/, "").trimEnd() !== "---") return text;
  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/, "");
    if (line.trimEnd() === "---") break;
    const match = PLAIN_DESCRIPTION.exec(line);
    const value = match?.[2];
    if (!match || value === undefined || !/:(\s|$)/.test(value)) continue;
    lines[i] =
      `${match[1]}${JSON.stringify(value)}${(lines[i] as string).endsWith("\r") ? "\r" : ""}`;
  }
  return lines.join("\n");
}

function goString(value: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: "" };
  if (typeof value === "string") return { ok: true, value };
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    return { ok: true, value: String(value) };
  return { ok: false, error: Array.isArray(value) ? "a list" : "a mapping" };
}

type RuleFields = Record<keyof typeof RULES.keys, string>;

type DecodedRule =
  | { kind: "ok"; fields: RuleFields; body: string }
  | { kind: "none"; body: string }
  | { kind: "invalid"; error: string };

export function decodeRule(parse: Parsers, text: string): DecodedRule {
  const front = readFrontmatter(parse, normalizeDescriptionLine(text));
  if (front.error !== undefined)
    return { kind: "invalid", error: `failed to parse frontmatter yaml: ${front.error}` };
  if (!front.data) return { kind: "none", body: front.body };
  const fields = {} as RuleFields;
  for (const [field, key] of Object.entries(RULES.keys) as [keyof RuleFields, string][]) {
    const read = goString(front.data[key]);
    if (!read.ok)
      return {
        kind: "invalid",
        error: `failed to parse frontmatter yaml: ${key} is ${read.error}`,
      };
    fields[field] = read.value;
  }
  return { kind: "ok", fields, body: front.body };
}

export function ruleGlobs(fields: RuleFields): string[] {
  const raw = fields.globs !== "" ? fields.globs : fields.glob;
  return raw
    .split(RULES.globSeparator)
    .map((pattern) => pattern.trim())
    .filter(Boolean);
}

export function ruleGlobMatcher(globs: readonly string[]): (absolutePath: string) => boolean {
  return globMatcher(globs, {
    base: undefined,
    slashlessAnyDepth: false,
    leadingSlashAnchors: false,
    braceBudget: undefined,
    brackets: true,
    basename: true,
  });
}

function markdownFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(RULES.extension))
      .sort()
      .map((name) => join(dir, name))
      .filter(isFile);
  } catch {
    return [];
  }
}

function ruleSource(
  path: string,
  scope: Scope,
  parse: Parsers,
  diagnostics: Diagnostic[],
): RuleSource | undefined {
  const text = readFile(path);
  if (text === undefined) return undefined;
  const name = basename(path, RULES.extension);
  const decoded = decodeRule(parse, text);
  if (decoded.kind === "invalid") {
    diagnostics.push(diagnostic("invalid", path, name, `${decoded.error}; the rule is discarded`));
    return undefined;
  }
  if (decoded.kind === "none") {
    diagnostics.push(
      diagnostic("skipped", path, name, "a rule file needs frontmatter with a trigger"),
    );
    return undefined;
  }
  const raw = decoded.fields.trigger.trim();
  const kind = Object.hasOwn(RULES.triggers, raw)
    ? RULES.triggers[raw as keyof typeof RULES.triggers]
    : undefined;
  if (kind === undefined) {
    diagnostics.push(
      diagnostic(
        "skipped",
        path,
        name,
        `trigger ${JSON.stringify(raw)} is not one of ${Object.keys(RULES.triggers).join(", ")}`,
      ),
    );
    return undefined;
  }
  let trigger: RuleTrigger;
  if (kind === "glob") {
    const globs = ruleGlobs(decoded.fields);
    if (globs.length === 0)
      diagnostics.push(
        diagnostic("skipped", path, name, "a glob rule without globs never activates"),
      );
    trigger = { kind: "glob", globs, matches: ruleGlobMatcher(globs) };
  } else trigger = { kind };
  const body = decoded.body.trim();
  if (!body) return undefined;
  return {
    harness: "antigravity",
    path,
    scope,
    kind: "rule",
    name,
    description: decoded.fields.description || undefined,
    trigger,
    body,
  };
}

function contextSource(
  path: string,
  scope: Scope,
  parse: Parsers,
  diagnostics: Diagnostic[],
): RuleSource | undefined {
  const text = readFile(path);
  if (text === undefined) return undefined;
  const front = readFrontmatter(parse, normalizeDescriptionLine(text));
  if (front.error !== undefined)
    diagnostics.push(
      diagnostic("invalid", path, undefined, `frontmatter does not parse: ${front.error}`),
    );
  const body = (front.error === undefined ? front.body : text).trim();
  if (!body) return undefined;
  let description: string | undefined;
  for (const key of CONTEXT.descriptionKeys) {
    const value = front.data?.[key];
    if (typeof value === "string" && value.trim()) {
      description = value;
      break;
    }
  }
  return {
    harness: "antigravity",
    path,
    scope,
    kind: "context",
    name: basename(path),
    description,
    trigger: { kind: "always" },
    body,
  };
}

function declinedDiagnostics(
  home: string,
  levels: readonly string[],
  personal: string | undefined,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const plugins = join(home, DECLINED.plugins.userDir);
  try {
    if (readdirSync(plugins).length > 0)
      out.push(diagnostic("unsupported", plugins, "plugins", DECLINED.plugins.message));
  } catch {}
  const roots = [
    join(home, "config"),
    ...levels.flatMap((dir) => CUSTOMIZATION.dirs.map((name) => join(dir, name))),
    ...(personal === undefined ? [] : [personal]),
  ];
  for (const root of roots)
    for (const file of DECLINED.manifests.files) {
      const path = join(root, file);
      if (isFile(path)) out.push(diagnostic("unsupported", path, file, DECLINED.manifests.message));
    }
  return out;
}

/**
 * A global context file whose real path is that of an always-on project rule that resolves inside the
 * repository root (or the working directory outside a repository) and outside the home and config
 * folders is skipped, so the project copy loads. A rule inside a working directory or repository root
 * that itself lies in or equals one of those folders counts as outside them.
 */
export function antigravityRules(ctx: DiscoveryContext): Discovery<RuleSource> {
  const home = antigravityHome(ctx).path;
  const items: RuleSource[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  const add = (source: RuleSource | undefined) => {
    if (!source) return;
    const real = realOrResolved(source.path);
    if (seen.has(real)) return;
    seen.add(real);
    items.push(source);
  };
  const project: Array<RuleSource | undefined> = [];
  const levels = projectLevels(workingDir(ctx));
  for (const level of levels) {
    const push = (source: RuleSource | undefined) => project.push(source);
    for (const file of CONTEXT.projectFiles)
      push(contextSource(join(level, file), "project", ctx.parse, diagnostics));
    for (const file of CONTEXT.projectFiles)
      push(
        contextSource(
          join(level, CUSTOMIZATION.contextDir, file),
          "project",
          ctx.parse,
          diagnostics,
        ),
      );
    for (const name of CUSTOMIZATION.dirs)
      for (const file of markdownFiles(join(level, name, RULES.projectDir)))
        push(ruleSource(file, "project", ctx.parse, diagnostics));
  }
  const personal = personalAgentsDir(ctx);
  if (personal !== undefined) {
    for (const file of CONTEXT.projectFiles)
      project.push(contextSource(join(personal, file), "project", ctx.parse, diagnostics));
    for (const file of markdownFiles(join(personal, RULES.projectDir)))
      project.push(ruleSource(file, "project", ctx.parse, diagnostics));
  }
  const homeRoots = [home, realOrResolved(home), realOrResolved(join(home, HOME.configDir))];
  const inHome = (path: string) => homeRoots.some((dir) => isWithin(dir, path));
  const start = workingDir(ctx);
  const workspace = realOrResolved(ctx.cwd);
  const lexicalRoot = repoRoot(start) ?? start;
  const root = realOrResolved(lexicalRoot);
  const nested = [ctx.cwd, start, workspace, root].filter(inHome);
  if (lexicalRoot !== root && inHome(lexicalRoot)) nested.push(lexicalRoot);
  const skipped = new Set<string>();
  for (const source of project) {
    if (source?.trigger.kind !== "always") continue;
    const real = realOrResolved(source.path);
    if (!isWithin(root, real)) continue;
    const inNested = nested.some((dir) => isWithin(dir, source.path) || isWithin(dir, real));
    if (inHome(real) && !inNested) continue;
    skipped.add(real);
  }
  for (const file of CONTEXT.userFiles) {
    const path = join(home, file);
    if (!skipped.has(realOrResolved(path)))
      add(contextSource(path, "user", ctx.parse, diagnostics));
  }
  for (const file of markdownFiles(join(home, RULES.userDir)))
    add(ruleSource(file, "user", ctx.parse, diagnostics));
  for (const source of project) add(source);
  diagnostics.push(...declinedDiagnostics(home, levels, personal));
  return { items, diagnostics };
}
