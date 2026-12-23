import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { asRecord, isFile, isWithin, realOrResolved } from "../../shared.js";
import { fmString, fmStringList, readFrontmatter } from "../common/frontmatter.js";
import { globMatcher } from "../common/glob.js";
import { ancestorDirs } from "../common/walk.js";
import type { Diagnostic, Discovery, DiscoveryContext, RuleSource, Scope } from "../types.js";
import { DECLINED, MEMORY, RULES } from "./profile.js";
import { claudeHome, mergedStrings, type SettingsFile, settingsFiles } from "./settings.js";

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

/** Removes HTML comments that start a line outside fenced code blocks. */
export function stripBlockComments(text: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  let inComment = false;
  for (const line of text.split("\n")) {
    if (inComment) {
      const end = line.indexOf("-->");
      if (end < 0) continue;
      inComment = false;
      const rest = line.slice(end + 3);
      if (rest.trim()) out.push(rest);
      continue;
    }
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
      const rest = line.slice(end + 3);
      if (rest.trim()) out.push(rest);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** `@path` imports outside code spans and fenced blocks; `\ ` escapes a space, quoted paths are not imports. */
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
}

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "claude", kind, path, subject: undefined, message };
}

/** The file itself, then its imports (up to four hops), each real path once. */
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
    if (memory.seen.has(real) || memory.excluded(target)) continue;
    if (scope === "project" && !isWithin(memory.realCwd, real)) {
      memory.diagnostics.push(
        diagnostic(
          "skipped",
          target,
          `external import from ${path} needs Claude Code's import approval; not loaded`,
        ),
      );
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
  if (memory.seen.has(real) || memory.excluded(path)) return [];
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
    if (scope === "project" && real !== resolve(file) && !isWithin(memory.realCwd, real)) {
      memory.diagnostics.push(
        diagnostic(
          "skipped",
          file,
          "symlinked rule outside the working directory needs Claude Code's import approval; not loaded",
        ),
      );
      continue;
    }
    const text = readFile(file);
    if (text === undefined) continue;
    memory.seen.add(real);
    const front = readFrontmatter(memory.ctx.parse, text);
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
  /** Whether a project path is the user's own CLAUDE.md, which loads once, as user memory. */
  isUserCopy(path: string): boolean;
  /** Whether a project rules folder is the user's own rules folder. */
  isUserRules(dir: string): boolean;
}

/** Settings, excludes and instruction mode shared by launch and on-demand loading. */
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
  const memory: MemoryContext = {
    ctx,
    realCwd: realOrResolved(ctx.cwd),
    excluded: (path) => excludes(resolve(path)) || excludes(realOrResolved(path)),
    seen: new Set(),
    diagnostics,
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

/** CLAUDE.md files, rules and AGENTS.md as Claude Code loads them at launch. */
export function claudeRules(ctx: DiscoveryContext): Discovery<RuleSource> {
  const { memory, mode, userClaude, userRules, isUserCopy, isUserRules } = memorySetup(ctx);
  const { realCwd, diagnostics } = memory;
  diagnostics.push(diagnostic("unsupported", undefined, DECLINED.managedMemory));
  if (mode === "managed-only") return { items: [], diagnostics };
  const items: RuleSource[] = [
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
  for (const dir of dirs) {
    for (const name of MEMORY.projectFiles) {
      const path = join(dir, name);
      if (isFile(path) && !isUserCopy(path)) items.push(...contextSources(memory, path, "project"));
    }
    if (readAgents)
      for (const name of MEMORY.agentsFiles) {
        const path = join(dir, name);
        if (isFile(path)) items.push(...contextSources(memory, path, "project"));
      }
    const rulesDir = join(dir, RULES.projectDir);
    if (!isUserRules(rulesDir)) items.push(...ruleSources(memory, rulesDir, "project", dir));
  }
  return { items, diagnostics };
}
