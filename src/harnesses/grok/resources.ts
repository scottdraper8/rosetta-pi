import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { asRecord, isDirectory, isFile, isWithin, realOrResolved } from "../../shared.js";
import { fmString, readFrontmatter } from "../common/frontmatter.js";
import { scanPolicy, skillRoots } from "../common/skills.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  McpListing,
  McpServerEntry,
  RuleSource,
  Scope,
  SkillRoot,
} from "../types.js";
import { homePath, readToml, type TomlFile, workspace } from "./paths.js";
import { COMMANDS, MCP, RULES, SKILLS } from "./profile.js";

const SCAN = scanPolicy({
  maxDepth: SKILLS.maxDepth,
  descendPastSkill: true,
  skipHidden: false,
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

/** `~/`-relative or absolute directory entries from config; anything else loads nothing. */
function configDirs(value: unknown, homeDir: string): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "string") return [];
    if (entry.startsWith("~/")) return [join(homeDir, entry.slice(2))];
    return isAbsolute(entry) ? [entry] : [];
  });
}

function userConfig(ctx: DiscoveryContext): TomlFile {
  return readToml(ctx.parse, join(homePath(ctx), MCP.configFile));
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
function fileKey(path: string): string {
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
  const add = (path: string, scope: Scope, kind: RuleSource["kind"], insideRoot?: string) => {
    const key = fileKey(path);
    if (seen.has(key)) return;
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
    if (text === undefined || !text.trim()) return;
    seen.add(key);
    items.push({
      harness: "grok",
      path,
      scope,
      kind,
      name: basename(path),
      description: undefined,
      trigger: { kind: "always" },
      body: text.trim(),
    });
  };
  for (const name of RULES.contextFiles) {
    const path = join(home, name);
    if (isFile(path)) add(path, "user", "context");
  }
  for (const path of markdownIn(join(home, RULES.userDir))) add(path, "user", "rule");
  for (const dir of RULES.declinedHome) {
    const path = join(ctx.homeDir, dir);
    if (isDirectory(path))
      diagnostics.push(
        diagnostic(
          "unsupported",
          path,
          dir,
          "Grok reads these rules through its Claude and Cursor compatibility; rosetta does not (D6)",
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
  if (ctx.includeProject) {
    const ws = workspace(ctx);
    for (const dir of ws.rulesDirs) {
      for (const name of RULES.contextFiles) {
        const path = join(dir, name);
        if (isFile(path)) add(path, "project", "context", ws.rulesRoot);
      }
      for (const path of markdownIn(join(dir, RULES.projectDir)))
        add(path, "project", "rule", ws.rulesRoot);
      for (const declined of RULES.declined) {
        const path = join(dir, declined);
        if (isFile(path) || isDirectory(path))
          diagnostics.push(
            diagnostic(
              "unsupported",
              path,
              declined,
              "Grok reads these rules through its Claude and Cursor compatibility; rosetta does not (D6)",
            ),
          );
      }
    }
  }
  return { items, diagnostics };
}

/** Config directories in Grok's priority order: cwd up to the repo root, then home. */
function configRoots(
  ctx: DiscoveryContext,
  project: readonly string[],
  user: readonly string[],
): Array<{ scope: Scope; paths: string[] }> {
  const groups: Array<{ scope: Scope; paths: string[] }> = [];
  if (ctx.includeProject) {
    const ws = workspace(ctx);
    const upward = [...ws.rulesDirs].reverse();
    groups.push({
      scope: "project",
      paths: upward.flatMap((dir) => project.map((sub) => join(dir, sub))),
    });
  }
  groups.push({ scope: "user", paths: [...user] });
  return groups;
}

function declinedDirs(ctx: DiscoveryContext, names: readonly string[], what: string): Diagnostic[] {
  const dirs = [ctx.homeDir, ...(ctx.includeProject ? workspace(ctx).rulesDirs : [])];
  return dirs.flatMap((dir) =>
    names
      .map((name) => join(dir, name))
      .filter(isDirectory)
      .map((path) =>
        diagnostic(
          "unsupported",
          path,
          what,
          `Grok reads ${what} here through its Claude and Cursor compatibility; rosetta does not (D6)`,
        ),
      ),
  );
}

export function grokSkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const home = homePath(ctx);
  const seen = new Set<string>();
  const user = [join(home, SKILLS.userDir), join(ctx.homeDir, SKILLS.agentsHomeDir)];
  const items = configRoots(ctx, SKILLS.projectDirs, user).flatMap((group) =>
    skillRoots("grok", group.scope, group.paths, SCAN, seen),
  );
  const config = userConfig(ctx);
  const extra =
    config.kind === "ok" ? asRecord(config.value[SKILLS.pathsTable])?.[SKILLS.pathsKey] : undefined;
  items.push(...skillRoots("grok", "user", configDirs(extra, ctx.homeDir), SCAN, seen));
  return { items, diagnostics: declinedDirs(ctx, SKILLS.declined, "skills") };
}

/** Grok's argument placeholders, filled in one pass. */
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
    const name = declared.value.trim().replace(/[\s_]+/g, "-");
    if (COMMANDS.validName.test(name)) return name;
  }
  return basename(file, COMMANDS.extension);
}

export function grokCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = homePath(ctx);
  const user = [join(home, COMMANDS.userDir), join(ctx.homeDir, COMMANDS.agentsHomeDir)];
  const items: CommandFile[] = [];
  const diagnostics: Diagnostic[] = declinedDirs(ctx, COMMANDS.declined, "commands");
  const seenDirs = new Set<string>();
  for (const group of configRoots(ctx, COMMANDS.projectDirs, user)) {
    for (const dir of group.paths) {
      if (!isDirectory(dir)) continue;
      const real = realOrResolved(dir);
      if (seenDirs.has(real)) continue;
      seenDirs.add(real);
      const skillsDir = join(dirname(dir), SKILLS.userDir);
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
        const description = fmString(front.data, COMMANDS.descriptionKey);
        const body = front.body;
        items.push({
          harness: "grok",
          path,
          scope: group.scope,
          name,
          description: description.kind === "ok" ? description.value : undefined,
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

function servers(table: unknown, disabled: ReadonlySet<string>): McpServerEntry[] {
  const record = asRecord(table);
  if (!record) return [];
  return Object.entries(record).map(([name, value]) => ({
    name,
    enabled: asRecord(value)?.[MCP.enabledKey] !== false && !disabled.has(name),
  }));
}

export function grokMcp(ctx: DiscoveryContext): Discovery<McpListing> {
  const items: McpListing[] = [];
  const diagnostics: Diagnostic[] = [];
  const userPath = join(homePath(ctx), MCP.configFile);
  const user = readToml(ctx.parse, userPath);
  const disabledList = user.kind === "ok" ? user.value[MCP.disabledKey] : undefined;
  const disabled = new Set(
    Array.isArray(disabledList) ? disabledList.filter((item) => typeof item === "string") : [],
  );
  const listing = (path: string, file: TomlFile, scope: Scope, label: string) => {
    if (file.kind === "invalid") {
      diagnostics.push(diagnostic("invalid", path, undefined, `not valid TOML: ${file.error}`));
      return;
    }
    if (file.kind !== "ok") return;
    items.push({
      harness: "grok",
      label,
      path,
      scope,
      servers: servers(file.value[MCP.serversKey], disabled),
    });
  };
  if (ctx.includeProject) {
    const ws = workspace(ctx);
    for (const dir of [...ws.rulesDirs].reverse()) {
      const path = join(dir, MCP.projectConfig);
      listing(path, readToml(ctx.parse, path), "project", `${basename(dir)}/${MCP.projectConfig}`);
      for (const name of MCP.declined) {
        const declined = join(dir, name);
        if (isFile(declined))
          diagnostics.push(
            diagnostic(
              "unsupported",
              declined,
              name,
              "Grok reads MCP servers here through its compatibility; rosetta does not (D6)",
            ),
          );
      }
    }
  }
  listing(userPath, user, "user", `${MCP.configFile} (user)`);
  return { items, diagnostics };
}
