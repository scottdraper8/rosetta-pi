import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { scanSkills } from "../../scan.js";
import { asRecord, isDirectory, isFile, isWithin, realOrResolved } from "../../shared.js";
import { fmString, readFrontmatter } from "../common/frontmatter.js";
import { gitignoreMatcher } from "../common/gitignore.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  RuleSource,
  Scope,
  SkillRoot,
} from "../types.js";
import { homePath, readToml, type TomlFile, workspace } from "./paths.js";
import { COMMANDS, CONFIG, RULES, SKILLS } from "./profile.js";

const SCAN = scanPolicy({
  maxDepth: SKILLS.maxDepth,
  descendPastSkill: true,
  skipHidden: true,
  skipNames: [],
  followSymlinks: true,
  versionedPackages: false,
});

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "grok", kind, path, subject, message };
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

function configDirs(value: unknown, homeDir: string): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "string") return [];
    if (entry.startsWith("~/")) return [join(homeDir, entry.slice(2))];
    return isAbsolute(entry) ? [entry] : [];
  });
}

function userConfig(ctx: DiscoveryContext): TomlFile {
  return readToml(ctx.parse, join(homePath(ctx), CONFIG.file));
}

function markdownIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => extname(name) === RULES.extension)
      .sort()
      .map((name) => join(dir, name))
      .filter(isFile);
  } catch {
    return [];
  }
}

/** Identity of a file on disk, so names that reach one file on a case-insensitive volume count once. */
export function fileKey(path: string): string {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return realOrResolved(path);
  }
}

export function grokRules(ctx: DiscoveryContext): Discovery<RuleSource> {
  const home = homePath(ctx);
  const items: RuleSource[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  const ws = workspace(ctx);
  const ignored = ws.repo && !ws.worktreeMoved ? gitignoreMatcher(ws.root) : () => false;
  const add = (path: string, scope: Scope, kind: RuleSource["kind"], insideRoot?: string) => {
    const key = fileKey(path);
    if (seen.has(key)) return;
    if (insideRoot !== undefined && ignored(path)) {
      diagnostics.push(
        diagnostic(
          "skipped",
          path,
          basename(path),
          "Grok skips files the repository's .gitignore ignores",
        ),
      );
      return;
    }
    if (insideRoot !== undefined && !isWithin(insideRoot, realOrResolved(path))) {
      diagnostics.push(
        diagnostic(
          "skipped",
          path,
          basename(path),
          "a symlinked project rule loads only when its target is inside the repository",
        ),
      );
      return;
    }
    const text = readFile(path);
    if (text === undefined) return;
    const body = (kind === "rule" ? readFrontmatter(ctx.parse, text).body : text).trim();
    if (!body) return;
    seen.add(key);
    items.push({
      harness: "grok",
      path,
      scope,
      kind,
      name: basename(path),
      description: undefined,
      trigger: { kind: "always" },
      body,
    });
  };
  for (const name of RULES.contextFiles) {
    const path = join(home, name);
    if (isFile(path)) add(path, "user", "context");
  }
  for (const path of markdownIn(join(home, RULES.userDir))) add(path, "user", "rule");
  for (const dir of RULES.declinedHome) {
    const path = join(ctx.homeDir, dir);
    if (isDirectory(path) || isFile(path))
      diagnostics.push(
        diagnostic(
          "unsupported",
          path,
          dir,
          "Grok reads these rules through its Claude and Cursor compatibility; rosetta does not",
        ),
      );
  }
  const config = userConfig(ctx);
  const extra =
    config.kind === "ok"
      ? asRecord(config.value[RULES.extraDirsTable])?.[RULES.extraDirsKey]
      : undefined;
  for (const dir of configDirs(extra, ctx.homeDir))
    for (const path of markdownIn(dir)) add(path, "user", "rule");
  const rulesRoot = ws.worktreeMoved ? ws.cwd : ws.rulesRoot;
  for (const dir of ws.worktreeMoved ? [ws.cwd] : ws.rulesDirs) {
    for (const name of RULES.contextFiles) {
      const path = join(dir, name);
      if (isFile(path)) add(path, "project", "context", rulesRoot);
    }
    for (const path of markdownIn(join(dir, RULES.projectDir)))
      add(path, "project", "rule", rulesRoot);
    for (const declined of RULES.declined) {
      const path = join(dir, declined);
      if ((isFile(path) || isDirectory(path)) && !ignored(path))
        diagnostics.push(
          diagnostic(
            "unsupported",
            path,
            declined,
            "Grok reads these rules through its Claude and Cursor compatibility; rosetta does not",
          ),
        );
    }
  }
  return { items, diagnostics };
}

export function configRoots(
  ctx: DiscoveryContext,
  project: readonly string[],
  user: readonly string[],
): Array<{ scope: Scope; paths: string[] }> {
  const groups: Array<{ scope: Scope; paths: string[] }> = [];
  const ws = workspace(ctx);
  const upward = ws.worktreeMoved ? [ws.cwd] : [...ws.rulesDirs].reverse();
  groups.push({
    scope: "project",
    paths: upward.flatMap((dir) => project.map((sub) => join(dir, sub))),
  });
  groups.push({ scope: "user", paths: [...user] });
  return groups;
}

function declinedDirs(ctx: DiscoveryContext, names: readonly string[], what: string): Diagnostic[] {
  const dirs = [ctx.homeDir, ...workspace(ctx).rulesDirs];
  return dirs.flatMap((dir) =>
    names
      .map((name) => join(dir, name))
      .filter(isDirectory)
      .map((path) =>
        diagnostic(
          "unsupported",
          path,
          what,
          `Grok reads ${what} here through its Claude and Cursor compatibility; rosetta does not`,
        ),
      ),
  );
}

interface SkillSettings {
  paths: string[];
  ignore: string[];
  disabled: Set<string>;
}

function skillSettings(ctx: DiscoveryContext): SkillSettings {
  const config = userConfig(ctx);
  const table = config.kind === "ok" ? asRecord(config.value[SKILLS.pathsTable]) : undefined;
  const disabled = table?.[SKILLS.disabledKey];
  return {
    paths: configDirs(table?.[SKILLS.pathsKey], ctx.homeDir),
    ignore: configDirs(table?.[SKILLS.ignoreKey], ctx.homeDir),
    disabled: new Set(
      Array.isArray(disabled) ? disabled.filter((x): x is string => typeof x === "string") : [],
    ),
  };
}

function normalName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

function firstParagraph(body: string): string | undefined {
  const paragraph = body.trim().split(/\r?\n\s*\r?\n/)[0];
  const joined = paragraph
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  return joined || undefined;
}

function skillName(ctx: DiscoveryContext, file: string): string {
  const front = readFrontmatter(ctx.parse, readFile(file) ?? "");
  const declared = fmString(front.data, COMMANDS.nameKey);
  const name = declared.kind === "ok" ? normalName(declared.value) : "";
  return COMMANDS.validName.test(name) ? name : basename(dirname(file));
}

export function grokSkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const home = homePath(ctx);
  const seen = new Set<string>();
  const settings = skillSettings(ctx);
  const diagnostics = declinedDirs(ctx, SKILLS.declined, "skills");
  const user = [join(home, SKILLS.userDir), join(ctx.homeDir, SKILLS.agentsHomeDir)];
  const ws = workspace(ctx);
  const inRepo =
    ws.repo && !ws.worktreeMoved ? settings.paths.filter((dir) => isWithin(ws.root, dir)) : [];
  const [project, users] = configRoots(ctx, SKILLS.projectDirs, user);
  const groups = [
    { scope: "project" as const, paths: [...(project?.paths ?? []), ...inRepo], bundled: false },
    { scope: "user" as const, paths: users?.paths ?? [], bundled: false },
    {
      scope: "user" as const,
      paths: settings.paths.filter((dir) => !inRepo.includes(dir)),
      bundled: false,
    },
    {
      scope: "user" as const,
      paths: [join(home, SKILLS.bundledDir), join(home, SKILLS.managedDir)],
      bundled: true,
    },
  ];
  const roots = groups.flatMap((group) =>
    skillRoots("grok", group.scope, group.paths, SCAN, seen, group.bundled),
  );
  const items = roots.map((root) => {
    const skipPaths = [...settings.ignore];
    if (settings.disabled.size)
      for (const file of scanSkills(root.path, { ...SCAN, skipPaths })) {
        const name = skillName(ctx, file);
        if (!settings.disabled.has(name)) continue;
        skipPaths.push(dirname(file));
        diagnostics.push(
          diagnostic(
            "skipped",
            file,
            name,
            "[skills] disabled in Grok's config.toml names this skill",
          ),
        );
      }
    return { ...root, scan: { ...SCAN, skipPaths } };
  });
  return { items, diagnostics };
}

const PLACEHOLDER =
  /\$\{ARGUMENTS\[(0|[1-9]\d*)\]\}|\$ARGUMENTS\[(0|[1-9]\d*)\]|\$\{ARGUMENTS\}|\$ARGUMENTS(?![A-Za-z0-9_])|\$(0|[1-9]\d*)(?!\d)|\$\{([A-Z_]+)\}/g;

export function renderGrokCommand(
  template: string,
  args: string,
  variables: Readonly<Record<string, string>>,
): string {
  const words = args.trim() ? args.trim().split(/\s+/) : [];
  const limit = Math.max(words.length, 1) + COMMANDS.positionalSlack;
  let used = false;
  const rendered = template.replace(
    PLACEHOLDER,
    (whole, braced?: string, indexed?: string, positional?: string, variable?: string) => {
      if (variable !== undefined) return variables[variable] ?? whole;
      if (positional !== undefined) {
        const index = Number(positional);
        if (index >= limit) return whole;
        used = true;
        return words[index] ?? "";
      }
      used = true;
      const index = braced ?? indexed;
      return index === undefined ? args : (words[Number(index)] ?? "");
    },
  );
  return !used && args.trim() ? `${rendered.trimEnd()}${COMMANDS.appendUnused}${args}` : rendered;
}

function commandName(file: string, data: Record<string, unknown> | undefined): string {
  const declared = fmString(data, COMMANDS.nameKey);
  if (declared.kind === "ok") {
    const name = normalName(declared.value);
    if (COMMANDS.validName.test(name)) return name;
  }
  return basename(file, COMMANDS.extension);
}

export function grokCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = homePath(ctx);
  const user = [join(home, COMMANDS.userDir), join(ctx.homeDir, COMMANDS.agentsHomeDir)];
  const items: CommandFile[] = [];
  const settings = skillSettings(ctx);
  const diagnostics: Diagnostic[] = declinedDirs(ctx, COMMANDS.declined, "commands");
  const seenDirs = new Set<string>();
  for (const group of configRoots(ctx, COMMANDS.projectDirs, user)) {
    for (const dir of group.paths) {
      if (!isDirectory(dir)) continue;
      const real = realOrResolved(dir);
      if (seenDirs.has(real)) continue;
      seenDirs.add(real);
      const skillsDir = join(dirname(dir), SKILLS.userDir);
      if (settings.ignore.some((ignore) => isWithin(ignore, dir))) continue;
      for (const path of markdownIn(dir)) {
        const text = readFile(path) ?? "";
        const front = readFrontmatter(ctx.parse, text);
        if (front.error)
          diagnostics.push(
            diagnostic(
              "invalid",
              path,
              basename(path),
              `frontmatter does not parse: ${front.error}`,
            ),
          );
        const name = commandName(path, front.data);
        if (isFile(join(skillsDir, name, SKILLS.file))) {
          diagnostics.push(
            diagnostic(
              "skipped",
              path,
              name,
              `the skill ${name} in the same directory takes precedence`,
            ),
          );
          continue;
        }
        if (settings.disabled.has(name)) {
          diagnostics.push(
            diagnostic(
              "skipped",
              path,
              name,
              "[skills] disabled in Grok's config.toml names this command",
            ),
          );
          continue;
        }
        const description = fmString(front.data, COMMANDS.descriptionKey);
        const body = front.body;
        items.push({
          harness: "grok",
          path,
          scope: group.scope,
          name,
          description: description.kind === "ok" ? description.value : firstParagraph(body),
          render: (args, context) => {
            const variables: Record<string, string> = {};
            for (const key of COMMANDS.skillDirVariables) variables[key] = dirname(path);
            for (const key of COMMANDS.sessionVariables) variables[key] = context.sessionId;
            return renderGrokCommand(body, args, variables);
          },
        });
      }
    }
  }
  return { items, diagnostics };
}
