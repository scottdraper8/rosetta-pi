import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { asRecord, errorMessage, isDirectory, isFile, realOrResolved } from "../../shared.js";
import { type ArgumentSyntax, renderArguments } from "../common/arguments.js";
import { fmString, fmStringList, readFrontmatter } from "../common/frontmatter.js";
import { ONE_LEVEL, scanPolicy, skillRoots } from "../common/skills.js";
import { ancestorDirs } from "../common/walk.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  McpListing,
  ParseResult,
  Parsers,
  Scope,
  SkillRoot,
} from "../types.js";
import { COMMANDS, DECLINED, MCP, SKILLS } from "./profile.js";
import {
  claudeConfigFile,
  claudeHome,
  mergedStrings,
  repoRoot,
  settingsFiles,
} from "./settings.js";

const SCAN = scanPolicy({ ...ONE_LEVEL, skipNames: SKILLS.reservedNames });

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "claude", kind, path, subject, message };
}

/** cwd and each parent up to the repository (or worktree) root; cwd alone outside a repository. */
function projectDirs(cwd: string): string[] {
  const real = realOrResolved(cwd);
  return ancestorDirs({ from: real, to: repoRoot(real) ?? real, filesystemRoot: true });
}

function skillPaths(ctx: DiscoveryContext): Array<{ scope: Scope; paths: string[] }> {
  const home = claudeHome(ctx).path;
  const groups: Array<{ scope: Scope; paths: string[] }> = [
    { scope: "user", paths: [join(home, SKILLS.userDir)] },
  ];
  if (ctx.includeProject)
    groups.push({
      scope: "project",
      paths: projectDirs(ctx.cwd).map((dir) => join(dir, SKILLS.projectDir)),
    });
  return groups;
}

/** Personal skills first, so they win a name clash with project skills. */
export function claudeSkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const seen = new Set<string>();
  const items = skillPaths(ctx).flatMap((group) =>
    skillRoots("claude", group.scope, group.paths, SCAN, seen),
  );
  return {
    items,
    diagnostics: [
      diagnostic("unsupported", undefined, "skills", DECLINED.managedSkills),
      diagnostic("unsupported", undefined, "plugins", DECLINED.plugins),
    ],
  };
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

/** The names a skill answers to: its folder name and its frontmatter `name`. */
function skillNames(roots: readonly SkillRoot[], parse: Parsers): Set<string> {
  const names = new Set<string>();
  for (const root of roots) {
    let entries: string[];
    try {
      entries = readdirSync(root.path);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.startsWith(".") || root.scan.skipNames.includes(entry)) continue;
      const text = readText(join(root.path, entry, SKILLS.file));
      if (text === undefined) continue;
      names.add(entry);
      const name = fmString(readFrontmatter(parse, text).data, "name");
      if (name.kind === "ok" && name.value) names.add(name.value);
    }
  }
  return names;
}

function commandFiles(dir: string, visited = new Set<string>()): string[] {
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
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isDirectory()) files.push(...commandFiles(path, visited));
    else if (stats.isFile() && name.endsWith(COMMANDS.extension)) files.push(path);
  }
  return files;
}

/** `frontend/component.md` under the commands folder is `frontend:component`. */
export function commandName(root: string, file: string): string {
  return relative(root, file)
    .slice(0, -COMMANDS.extension.length)
    .split(/[\\/]/)
    .join(COMMANDS.namespaceSeparator);
}

function syntax(names: readonly string[], variables: Record<string, string>): ArgumentSyntax {
  return {
    whole: COMMANDS.wholeArguments,
    indexed: true,
    positional: true,
    base: 0,
    names,
    variables,
    backslashEscape: true,
    appendUnused: COMMANDS.appendUnused,
    split: "shell",
  };
}

/** Renders the command file as it reads now, the way Claude Code expands it. */
function renderer(path: string, parse: Parsers): NonNullable<CommandFile["render"]> {
  return (args, context) => {
    const text = readText(path);
    if (text === undefined) throw new Error(`${path} can no longer be read`);
    const front = readFrontmatter(parse, text);
    const declared = fmStringList(front.data, COMMANDS.argumentsKey, /\s+/);
    const names = declared.kind === "ok" ? declared.value.filter(Boolean) : [];
    return renderArguments(
      front.body,
      args,
      syntax(names, {
        [COMMANDS.variables.sessionId]: context.sessionId,
        [COMMANDS.variables.skillDir]: dirname(path),
        [COMMANDS.variables.projectDir]: context.launchCwd,
      }),
    );
  };
}

/** Command files, personal before project, every one rendered so Claude's placeholders apply. */
export function claudeCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = claudeHome(ctx).path;
  const roots: Array<{ scope: Scope; path: string }> = [
    { scope: "user", path: join(home, COMMANDS.userDir) },
  ];
  if (ctx.includeProject)
    for (const dir of projectDirs(ctx.cwd))
      roots.push({ scope: "project", path: join(dir, COMMANDS.projectDir) });
  const skills = skillNames(claudeSkills(ctx).items, ctx.parse);
  const items: CommandFile[] = [];
  const diagnostics: Diagnostic[] = [];
  const seenRoots = new Set<string>();
  for (const root of roots) {
    if (!isDirectory(root.path)) continue;
    const real = realOrResolved(root.path);
    if (seenRoots.has(real)) continue;
    seenRoots.add(real);
    for (const file of commandFiles(root.path)) {
      const name = commandName(root.path, file);
      if (skills.has(name)) {
        diagnostics.push(
          diagnostic(
            "skipped",
            file,
            name,
            `a skill named ${name} takes precedence over this command`,
          ),
        );
        continue;
      }
      const text = readText(file) ?? "";
      const front = readFrontmatter(ctx.parse, text);
      if (front.error)
        diagnostics.push(
          diagnostic("invalid", file, name, `frontmatter does not parse: ${front.error}`),
        );
      if (COMMANDS.shellInjection.some((marker) => front.body.includes(marker)))
        diagnostics.push(
          diagnostic(
            "unsupported",
            file,
            name,
            "shell injection (!`command`) is left as literal text; the command is not run",
          ),
        );
      const description = fmString(front.data, COMMANDS.descriptionKey);
      items.push({
        harness: "claude",
        path: file,
        scope: root.scope,
        name,
        description: description.kind === "ok" ? description.value : undefined,
        render: renderer(file, ctx.parse),
      });
    }
  }
  return { items, diagnostics };
}

function readJsonFile(path: string): ParseResult<unknown> | undefined {
  if (!isFile(path)) return undefined;
  const text = readText(path);
  if (text === undefined) return { ok: false, error: `${path} cannot be read` };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

function servers(
  value: unknown,
  disabled: ReadonlySet<string>,
): Array<{ name: string; enabled: boolean }> {
  const record = asRecord(value);
  if (!record) return [];
  return Object.keys(record)
    .filter((name) => asRecord(record[name]))
    .map((name) => ({ name, enabled: !disabled.has(name) }));
}

function stringSet(value: unknown): Set<string> {
  return new Set(Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
}

/** `.mcp.json` `mcpServers` in cwd and the repository root, then `.claude.json` user and local scope. */
export function claudeMcp(ctx: DiscoveryContext): Discovery<McpListing> {
  const items: McpListing[] = [];
  const diagnostics: Diagnostic[] = [];
  const cwd = realOrResolved(ctx.cwd);
  const root = repoRoot(cwd);
  if (ctx.includeProject) {
    const disabled = new Set(mergedStrings(settingsFiles(ctx), MCP.projectDisabledKey));
    const dirs = root && root !== cwd ? [cwd, root] : [cwd];
    for (const dir of dirs) {
      const path = join(dir, MCP.projectFile);
      const read = readJsonFile(path);
      if (read === undefined) continue;
      if (!read.ok) {
        diagnostics.push(diagnostic("invalid", path, undefined, read.error));
        continue;
      }
      items.push({
        harness: "claude",
        label: `${basename(dir)}/${MCP.projectFile}`,
        path,
        scope: "project",
        servers: servers(asRecord(read.value)?.[MCP.serversKey], disabled),
      });
    }
  }
  const configPath = claudeConfigFile(ctx);
  const config = readJsonFile(configPath);
  if (config && !config.ok)
    diagnostics.push(diagnostic("invalid", configPath, undefined, config.error));
  const data = config?.ok ? asRecord(config.value) : undefined;
  if (data) {
    const projects = asRecord(data[MCP.projectsKey]);
    const keys = root && root !== cwd ? [cwd, root] : [cwd];
    const project = keys.map((key) => asRecord(projects?.[key])).find(Boolean);
    const disabled = stringSet(project?.[MCP.disabledKey]);
    items.push({
      harness: "claude",
      label: `${basename(configPath)} (user)`,
      path: configPath,
      scope: "user",
      servers: servers(data[MCP.serversKey], disabled),
    });
    if (ctx.includeProject && project)
      items.push({
        harness: "claude",
        label: `${basename(configPath)} (local)`,
        path: configPath,
        scope: "user",
        servers: servers(project[MCP.serversKey], disabled),
      });
  }
  return { items, diagnostics };
}
