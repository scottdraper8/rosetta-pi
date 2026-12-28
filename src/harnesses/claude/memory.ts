import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { asRecord, isFile, isWithin, realOrResolved } from "../../shared.js";
import { fmString, fmStringList, readFrontmatter } from "../common/frontmatter.js";
import { globMatcher } from "../common/glob.js";
import { ancestorDirs } from "../common/walk.js";
import type {
  ConsentPrompt,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  RuleSource,
  Scope,
} from "../types.js";
import { EXTERNAL_IMPORTS, MEMORY, RULES } from "./profile.js";
import {
  claudeConfigFile,
  claudeHome,
  managedDir,
  mergedStrings,
  repoRoot,
  type SettingsFile,
  settingsFiles,
} from "./settings.js";

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

export function stripBlockComments(text: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  let inComment = false;
  let afterComment = false;
  const keep = (rest: string) => {
    if (rest.trim()) out.push(rest);
    else afterComment = true;
  };
  for (const line of text.split("\n")) {
    if (inComment) {
      const end = line.indexOf("-->");
      if (end < 0) continue;
      inComment = false;
      keep(line.slice(end + 3));
      continue;
    }
    if (afterComment && !line.trim()) continue;
    afterComment = false;
    const marker = FENCE.exec(line)?.[1];
    if (marker && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
      out.push(line);
      continue;
    }
    if (fence === undefined && line.trimStart().startsWith("<!--")) {
      const start = line.indexOf("<!--");
      const end = line.indexOf("-->", start + 4);
      if (end < 0) {
        inComment = true;
        continue;
      }
      keep(line.slice(end + 3));
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

export function importPaths(text: string): string[] {
  const paths: string[] = [];
  let fence: string | undefined;
  for (const line of text.split("\n")) {
    const marker = FENCE.exec(line)?.[1];
    if (marker && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const visible = line.replace(/(`+)[\s\S]*?\1/g, (span) => " ".repeat(span.length));
    for (const match of visible.matchAll(/(?:^|\s)@((?:\\ |[^\s])+)/g)) {
      const raw = match[1] as string;
      if (/^["']/.test(raw)) continue;
      paths.push(raw.replace(/\\ /g, " "));
    }
  }
  return paths;
}

function resolveImport(raw: string, from: string, homeDir: string): string {
  if (raw === "~" || raw.startsWith("~/")) return join(homeDir, raw.slice(2));
  return isAbsolute(raw) ? resolve(raw) : resolve(dirname(from), raw);
}

export interface MemoryContext {
  ctx: DiscoveryContext;
  realCwd: string;
  excluded: (path: string) => boolean;
  seen: Set<string>;
  diagnostics: Diagnostic[];
  externalAllowed: boolean;
  external: string[];
}

const answers = new Map<string, boolean>();

function recordedDecision(ctx: DiscoveryContext, realCwd: string): boolean | undefined {
  let config: Record<string, unknown> | undefined;
  try {
    config = asRecord(JSON.parse(readFileSync(claudeConfigFile(ctx), "utf8")));
  } catch {
    return undefined;
  }
  const projects = asRecord(config?.[EXTERNAL_IMPORTS.projectsKey]);
  const root = repoRoot(realCwd);
  for (const key of root && root !== realCwd ? [realCwd, root] : [realCwd]) {
    const project = asRecord(projects?.[key]);
    if (!project) continue;
    if (project[EXTERNAL_IMPORTS.approvedKey] === true) return true;
    if (project[EXTERNAL_IMPORTS.shownKey] === true) return false;
  }
  return undefined;
}

export async function claudeConsent(ctx: DiscoveryContext, prompt: ConsentPrompt): Promise<void> {
  const realCwd = realOrResolved(ctx.cwd);
  if (!prompt.hasUI || answers.has(realCwd) || recordedDecision(ctx, realCwd) !== undefined) return;
  const setup = memorySetup(ctx);
  collectRules(setup);
  const external = [...new Set(setup.memory.external)];
  if (external.length === 0) return;
  answers.set(
    realCwd,
    await prompt.confirm(
      EXTERNAL_IMPORTS.title,
      [
        EXTERNAL_IMPORTS.body,
        "",
        EXTERNAL_IMPORTS.listLabel,
        ...external.map((path) => `- ${path}`),
      ].join("\n"),
    ),
  );
}

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "claude", kind, path, subject: undefined, message };
}

function withImports(
  memory: MemoryContext,
  path: string,
  scope: Scope,
  depth: number,
  text: string,
): Array<{ path: string; body: string }> {
  const items = [{ path, body: stripBlockComments(text) }];
  if (depth >= MEMORY.importHops) return items;
  for (const raw of importPaths(text)) {
    let target = resolveImport(raw, path, memory.ctx.homeDir);
    if (!isFile(target)) {
      const trimmed = raw.replace(/[.,;:)\]]+$/, "");
      if (trimmed === raw) continue;
      target = resolveImport(trimmed, path, memory.ctx.homeDir);
      if (!isFile(target)) continue;
    }
    const real = realOrResolved(target);
    if (memory.seen.has(real) || (scope !== "managed" && memory.excluded(target))) continue;
    if (scope === "project" && !isWithin(memory.realCwd, real) && !memory.externalAllowed) {
      memory.external.push(target);
      memory.diagnostics.push(diagnostic("skipped", target, EXTERNAL_IMPORTS.skipped(path)));
      continue;
    }
    const imported = readFile(target);
    if (imported === undefined) continue;
    memory.seen.add(real);
    items.push(...withImports(memory, target, scope, depth + 1, imported));
  }
  return items;
}

export function contextSources(memory: MemoryContext, path: string, scope: Scope): RuleSource[] {
  const real = realOrResolved(path);
  if (memory.seen.has(real) || (scope !== "managed" && memory.excluded(path))) return [];
  const text = readFile(path);
  if (text === undefined) return [];
  memory.seen.add(real);
  return withImports(memory, path, scope, 0, text).map((item) => ({
    harness: "claude",
    path: item.path,
    scope,
    kind: "context",
    name: basename(item.path),
    description: item.path === path ? undefined : `imported by ${path}`,
    trigger: { kind: "always" },
    body: item.body,
  }));
}

function markdownFiles(dir: string, visited = new Set<string>()): string[] {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return [];
  }
  if (visited.has(real)) return [];
  visited.add(real);
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const name of names) {
    const path = join(dir, name);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isDirectory()) files.push(...markdownFiles(path, visited));
    else if (stats.isFile() && name.endsWith(RULES.extension)) files.push(path);
  }
  return files;
}

export function ruleSources(
  memory: MemoryContext,
  rulesDir: string,
  scope: Scope,
  base: string,
): RuleSource[] {
  const sources: RuleSource[] = [];
  for (const file of markdownFiles(rulesDir)) {
    const real = realOrResolved(file);
    if (memory.seen.has(real) || memory.excluded(file)) continue;
    const linkedOut =
      scope === "project" && real !== resolve(file) && !isWithin(memory.realCwd, real);
    if (linkedOut && !memory.externalAllowed) {
      memory.external.push(file);
      memory.diagnostics.push(diagnostic("skipped", file, EXTERNAL_IMPORTS.skippedRule));
      continue;
    }
    const text = readFile(file);
    if (text === undefined) continue;
    const front = readFrontmatter(memory.ctx.parse, text);
    if (linkedOut && fmStringList(front.data, RULES.pathsKey, /,/).kind !== "absent") {
      memory.diagnostics.push(diagnostic("skipped", file, EXTERNAL_IMPORTS.skippedPathsRule));
      continue;
    }
    memory.seen.add(real);
    if (front.error)
      memory.diagnostics.push(
        diagnostic(
          "invalid",
          file,
          `frontmatter does not parse, so the rule always applies: ${front.error}`,
        ),
      );
    const paths = fmStringList(front.data, RULES.pathsKey, new RegExp(RULES.pathsSeparator));
    const globs = paths.kind === "ok" ? paths.value : [];
    if (paths.kind === "wrong-type")
      memory.diagnostics.push(
        diagnostic("invalid", file, `paths is a ${paths.actual}, not a list or a string`),
      );
    const description = fmString(front.data, "description");
    const name = relative(rulesDir, file).slice(0, -RULES.extension.length);
    const items = withImports(memory, file, scope, 0, front.body);
    const [own, ...imports] = items;
    if (!own) continue;
    const matcher = globMatcher(globs, {
      base,
      slashlessAnyDepth: true,
      leadingSlashAnchors: true,
      braceBudget: RULES.braceBudget,
      brackets: true,
      basename: false,
    });
    sources.push({
      harness: "claude",
      path: file,
      scope,
      kind: "rule",
      name,
      description: description.kind === "ok" ? description.value : undefined,
      trigger:
        globs.length > 0
          ? {
              kind: "glob",
              globs,
              matches: (absolutePath) =>
                matcher(absolutePath) || matcher(realOrResolved(absolutePath)),
            }
          : { kind: "always" },
      body: own.body,
    });
    for (const item of imports)
      sources.push({
        harness: "claude",
        path: item.path,
        scope,
        kind: "context",
        name: basename(item.path),
        description: `imported by ${file}`,
        trigger: { kind: "always" },
        body: item.body,
      });
  }
  return sources;
}

function instructionMode(files: readonly SettingsFile[]): string {
  let mode: string = MEMORY.defaultMode;
  for (const layer of ["user", "managed"] as const) {
    for (const file of files.filter((candidate) => candidate.layer === layer)) {
      const configs = asRecord(file.data?.pluginConfigs);
      for (const id of MEMORY.instructionPlugins) {
        const value = asRecord(asRecord(configs?.[id])?.options)?.instructionFiles;
        if (
          typeof value === "string" &&
          (MEMORY.instructionModes as readonly string[]).includes(value)
        )
          mode = value;
      }
    }
  }
  return mode;
}

export interface MemorySetup {
  memory: MemoryContext;
  mode: string;
  userClaude: string;
  userRules: string;
  isUserCopy(path: string): boolean;
  isUserRules(dir: string): boolean;
}

export function memorySetup(ctx: DiscoveryContext): MemorySetup {
  const home = claudeHome(ctx).path;
  const files = settingsFiles(ctx);
  const diagnostics: Diagnostic[] = [];
  for (const file of files)
    if (file.error) diagnostics.push(diagnostic("invalid", file.path, file.error));
  const excludes = globMatcher(mergedStrings(files, MEMORY.excludesKey), {
    base: undefined,
    slashlessAnyDepth: false,
    leadingSlashAnchors: false,
    braceBudget: RULES.braceBudget,
    brackets: true,
    basename: false,
  });
  const realCwd = realOrResolved(ctx.cwd);
  const memory: MemoryContext = {
    ctx,
    realCwd,
    excluded: (path) => excludes(resolve(path)) || excludes(realOrResolved(path)),
    seen: new Set(),
    diagnostics,
    externalAllowed: recordedDecision(ctx, realCwd) === true || answers.get(realCwd) === true,
    external: [],
  };
  const userClaude = join(home, MEMORY.userFile);
  const userRules = join(home, RULES.userDir);
  const homeClaude = realOrResolved(join(ctx.homeDir, ".claude"));
  return {
    memory,
    mode: instructionMode(files),
    userClaude,
    userRules,
    isUserCopy: (path) => {
      const real = realOrResolved(path);
      return real === realOrResolved(userClaude) || real === join(homeClaude, MEMORY.userFile);
    },
    isUserRules: (dir) => {
      const real = realOrResolved(dir);
      return real === realOrResolved(userRules) || real === join(homeClaude, RULES.userDir);
    },
  };
}

function managedSources(memory: MemoryContext): RuleSource[] {
  const items = contextSources(memory, join(managedDir(memory.ctx), MEMORY.managedFile), "managed");
  for (const file of settingsFiles(memory.ctx)) {
    const inline = file.layer === "managed" ? file.data?.[MEMORY.managedKey] : undefined;
    if (typeof inline === "string" && inline.trim())
      items.push({
        harness: "claude",
        path: file.path,
        scope: "managed",
        kind: "context",
        name: `${basename(file.path)} ${MEMORY.managedKey}`,
        description: undefined,
        trigger: { kind: "always" },
        body: inline,
      });
  }
  return items;
}

export function claudeRules(ctx: DiscoveryContext): Discovery<RuleSource> {
  return collectRules(memorySetup(ctx));
}

function collectRules(setup: MemorySetup): Discovery<RuleSource> {
  const { memory, mode, userClaude, userRules, isUserCopy, isUserRules } = setup;
  const { realCwd, diagnostics } = memory;
  const managed = managedSources(memory);
  if (mode === "managed-only") return { items: managed, diagnostics };
  const items: RuleSource[] = [
    ...managed,
    ...contextSources(memory, userClaude, "user"),
    ...ruleSources(memory, userRules, "user", realCwd),
  ];
  const dirs = ancestorDirs({ from: realCwd, to: undefined, filesystemRoot: false }).reverse();
  const memoryFiles = dirs.flatMap((dir) =>
    MEMORY.projectFiles
      .map((name) => join(dir, name))
      .filter((path) => isFile(path) && !isUserCopy(path)),
  );
  const readAgents =
    mode === MEMORY.andAgentsMode ||
    (mode === "claude-md-or-agents-md" && memoryFiles.length === 0);
  const memoryFile = (path: string) => {
    if (isFile(path) && !isUserCopy(path)) items.push(...contextSources(memory, path, "project"));
  };
  for (const dir of dirs) {
    for (const name of MEMORY.projectFiles)
      if (name !== MEMORY.localFile) memoryFile(join(dir, name));
    if (readAgents)
      for (const name of MEMORY.agentsFiles) {
        const path = join(dir, name);
        if (isFile(path)) items.push(...contextSources(memory, path, "project"));
      }
    const rulesDir = join(dir, RULES.projectDir);
    if (!isUserRules(rulesDir)) items.push(...ruleSources(memory, rulesDir, "project", dir));
    memoryFile(join(dir, MEMORY.localFile));
  }
  return { items, diagnostics };
}
