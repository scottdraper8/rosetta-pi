import { basename, dirname, join, relative, sep } from "node:path";
import { scanSkills } from "../../scan.js";
import { isFile, isWithin, realOrResolved } from "../../shared.js";
import { shellWords } from "../common/arguments.js";
import { fmString, readFrontmatter } from "../common/frontmatter.js";
import { skillRoots } from "../common/skills.js";
import { ancestorDirs } from "../common/walk.js";
import type {
  Discovery,
  DiscoveryContext,
  FileAccess,
  OnAccessFolder,
  RuleSource,
  SkillFile,
} from "../types.js";
import {
  claudeRules,
  contextSources,
  type MemorySetup,
  memorySetup,
  ruleSources,
} from "./memory.js";
import { MEMORY, NESTED_MEMORY, RULES, SKILLS } from "./profile.js";
import { readText, renderer, SCAN } from "./resources.js";

export function bashViewedFile(command: string): string | undefined {
  const views = NESTED_MEMORY.bashViews;
  if (views.disqualified.test(command)) return undefined;
  const [program, ...args] = shellWords(command.trim());
  if (program === undefined) return undefined;
  const isSearch = (views.search as readonly string[]).includes(program);
  const isSed = program === views.sed;
  if (!isSearch && !isSed && !(views.files as readonly string[]).includes(program))
    return undefined;
  const operands: string[] = [];
  let patternGiven = false;
  let quiet = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("-") && arg !== "-") {
      if (arg === "-n") quiet = true;
      if ((views.patternOptions as readonly string[]).includes(arg)) patternGiven = true;
      if ((views.valueOptions as readonly string[]).includes(arg) && !(isSed && arg === "-n")) i++;
      continue;
    }
    operands.push(arg);
  }
  if (isSed) {
    const [script, ...files] = operands;
    if (!quiet || script === undefined || !views.sedScript.test(script)) return undefined;
    return files.length === 1 ? files[0] : undefined;
  }
  const files = isSearch && !patternGiven ? operands.slice(1) : operands;
  return files.length === 1 ? files[0] : undefined;
}

function accessed(access: FileAccess): Array<{ path: string; read: boolean }> {
  const raw = access.input.path;
  if ((NESTED_MEMORY.pathTools as readonly string[]).includes(access.toolName))
    return typeof raw === "string" && raw
      ? [{ path: access.resolvePath(raw), read: access.toolName === NESTED_MEMORY.readTool }]
      : [];
  if (access.toolName !== NESTED_MEMORY.shellTool) return [];
  const command = access.input.command;
  const viewed = typeof command === "string" ? bashViewedFile(command) : undefined;
  if (!viewed) return [];
  const path = access.resolvePath(viewed);
  return printedFileText(access.output, path) ? [{ path, read: false }] : [];
}

function printedFileText(output: string, path: string): boolean {
  const text = readText(path);
  if (text === undefined) return false;
  return output.split("\n").some((line) => {
    const shown = line.replace(NESTED_MEMORY.bashViews.linePrefix, "");
    return shown.trim() !== "" && (text.includes(line) || text.includes(shown));
  });
}

function sizeLimit(access: FileAccess): number {
  const limit = NESTED_MEMORY.sizeLimit;
  if (access.contextWindow === undefined || access.contextWindow < limit.largeWindowTokens)
    return limit.small;
  return access.model !== undefined && limit.earlierModels.test(access.model)
    ? limit.earlierLarge
    : limit.large;
}

function clipped(rule: RuleSource, limit: number): RuleSource {
  if (rule.body.length <= limit) return rule;
  return {
    ...rule,
    body: `${rule.body.slice(0, limit)}\n\n[Only the first ${limit} characters of ${rule.path} are shown. Read the file for the rest.]`,
  };
}

export function claudeRulesOnAccess(
  ctx: DiscoveryContext,
  access: FileAccess,
): Discovery<RuleSource> {
  const files = accessed(access);
  if (files.length === 0) return { items: [], diagnostics: [] };
  const setup = memorySetup(ctx);
  const { memory } = setup;
  const reported = memory.diagnostics.length;
  const items: RuleSource[] = [];
  const readsAgents = agentsInUse(setup);
  for (const file of files) {
    const real = realOrResolved(file.path);
    const own = dirname(real);
    if (own === memory.realCwd || !isWithin(memory.realCwd, own)) continue;
    memory.seen.add(real);
    const below = relative(memory.realCwd, own).split(sep);
    for (let depth = 1; depth <= below.length; depth++) {
      const dir = join(memory.realCwd, ...below.slice(0, depth));
      for (const name of NESTED_MEMORY.files) {
        const path = join(dir, name);
        if (isFile(path) && !setup.isUserCopy(path))
          items.push(...contextSources(memory, path, "project"));
      }
      if (file.read && readsAgents && !MEMORY.projectFiles.some((name) => isFile(join(dir, name))))
        items.push(...contextSources(memory, join(dir, NESTED_MEMORY.agentsFile), "project"));
      const rulesDir = join(dir, RULES.projectDir);
      if (!setup.isUserRules(rulesDir))
        items.push(
          ...ruleSources(memory, rulesDir, "project", dir).filter(
            (rule) => rule.trigger.kind !== "glob" || rule.trigger.matches(file.path),
          ),
        );
    }
  }
  for (const file of files)
    for (const rule of claudeRules(ctx).items)
      if (rule.trigger.kind === "glob" && rule.trigger.matches(file.path)) items.push(rule);
  const limit = sizeLimit(access);
  return {
    items: items.map((rule) => ({
      ...clipped(rule, limit),
      name:
        rule.kind === "context"
          ? relative(memory.realCwd, rule.path) || basename(rule.path)
          : rule.name,
      trigger: { kind: "always" },
    })),
    diagnostics: memory.diagnostics.slice(reported),
  };
}

function agentsInUse(setup: MemorySetup): boolean {
  if (setup.mode === MEMORY.andAgentsMode) return true;
  if (setup.mode !== MEMORY.defaultMode) return false;
  return !ancestorDirs({ from: setup.memory.realCwd, to: undefined, filesystemRoot: false }).some(
    (dir) =>
      MEMORY.projectFiles.some((name) => {
        const path = join(dir, name);
        return isFile(path) && !setup.isUserCopy(path);
      }),
  );
}

function belowCwd(realCwd: string, file: string): string[] {
  const own = dirname(realOrResolved(file));
  if (own === realCwd || !isWithin(realCwd, own)) return [];
  const below = relative(realCwd, own).split(sep);
  return below.map((_, index) => join(realCwd, ...below.slice(0, index + 1)));
}

function nestedSkills(
  ctx: DiscoveryContext,
  realCwd: string,
  dir: string,
  seen: Set<string>,
): SkillFile[] {
  const items: SkillFile[] = [];
  for (const root of skillRoots("claude", "project", [join(dir, SKILLS.projectDir)], SCAN, seen))
    for (const path of scanSkills(root.path, root.scan)) {
      const text = readText(path);
      if (text === undefined) continue;
      const front = readFrontmatter(ctx.parse, text);
      const named = fmString(front.data, SKILLS.nameKey);
      const described = fmString(front.data, SKILLS.descriptionKey);
      const name = named.kind === "ok" && named.value ? named.value : basename(dirname(path));
      const description =
        described.kind === "ok" && described.value
          ? described.value
          : (front.body.split("\n").find((line) => line.trim()) ?? "").trim();
      items.push({
        harness: "claude",
        path,
        scope: "project",
        name,
        qualifiedName: `${relative(realCwd, dir).split(sep).join("/")}${SKILLS.qualifierSeparator}${name}`,
        directory: relative(realCwd, dir).split(sep).join("/"),
        description,
        modelInvocable: front.data?.[SKILLS.disableModelKey] !== true,
        render: renderer(path, ctx, "project"),
      });
    }
  return items;
}

export function claudeSkillsOnAccess(
  ctx: DiscoveryContext,
  access: FileAccess,
): Discovery<SkillFile> {
  const realCwd = realOrResolved(ctx.cwd);
  const items: SkillFile[] = [];
  const seen = new Set<string>();
  for (const file of accessed(access))
    for (const dir of belowCwd(realCwd, file.path))
      items.push(...nestedSkills(ctx, realCwd, dir, seen));
  return { items, diagnostics: [] };
}

/** What Claude would load from each folder below the working directory once a file in it is used. */
export function claudeOnAccessInventory(
  ctx: DiscoveryContext,
  dirs: readonly string[],
): OnAccessFolder[] {
  const setup = memorySetup(ctx);
  const { memory } = setup;
  const readsAgents = agentsInUse(setup);
  const seen = new Set<string>();
  const folders: OnAccessFolder[] = [];
  for (const dir of dirs) {
    const real = realOrResolved(dir);
    if (real === memory.realCwd || !isWithin(memory.realCwd, real)) continue;
    const rules: RuleSource[] = [];
    for (const name of NESTED_MEMORY.files) {
      const path = join(real, name);
      if (isFile(path) && !setup.isUserCopy(path))
        rules.push(...contextSources(memory, path, "project"));
    }
    if (readsAgents && !MEMORY.projectFiles.some((name) => isFile(join(real, name))))
      rules.push(...contextSources(memory, join(real, NESTED_MEMORY.agentsFile), "project"));
    const rulesDir = join(real, RULES.projectDir);
    if (!setup.isUserRules(rulesDir)) rules.push(...ruleSources(memory, rulesDir, "project", real));
    const skills = nestedSkills(ctx, memory.realCwd, real, seen);
    if (rules.length || skills.length)
      folders.push({
        folder: real,
        rules: rules.map((rule) => ({
          ...rule,
          name: rule.kind === "context" ? relative(memory.realCwd, rule.path) : rule.name,
        })),
        skills,
      });
  }
  return folders;
}
