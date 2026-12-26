import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { asRecord, errorMessage, isDirectory, isFile, realOrResolved } from "../../shared.js";
import { type ArgumentSyntax, renderArguments } from "../common/arguments.js";
import { fmString, fmStringList, readFrontmatter } from "../common/frontmatter.js";
import { ONE_LEVEL, scanPolicy, skillRoots } from "../common/skills.js";
import { ancestorDirs } from "../common/walk.js";
import type {
  CommandContext,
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
import { commandPattern, parseRule, subcommands } from "./condition.js";
import { COMMANDS, DECLINED, ENV, INJECTION, MCP, SKILLS } from "./profile.js";
import {
  claudeConfigFile,
  claudeHome,
  managedDir,
  mergedStrings,
  repoRoot,
  resolvedBoolean,
  type SettingsFile,
  settingsFiles,
} from "./settings.js";

export const SCAN = scanPolicy({ ...ONE_LEVEL, skipNames: SKILLS.reservedNames });

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "claude", kind, path, subject, message };
}

function projectDirs(cwd: string): string[] {
  const real = realOrResolved(cwd);
  return ancestorDirs({ from: real, to: repoRoot(real) ?? real, filesystemRoot: true });
}

function skillPaths(ctx: DiscoveryContext): Array<{ scope: Scope; paths: string[] }> {
  const home = claudeHome(ctx).path;
  const groups: Array<{ scope: Scope; paths: string[] }> = [
    { scope: "managed", paths: [join(managedDir(ctx), SKILLS.projectDir)] },
    { scope: "user", paths: [join(home, SKILLS.userDir)] },
  ];
  groups.push({
    scope: "project",
    paths: projectDirs(ctx.cwd).map((dir) => join(dir, SKILLS.projectDir)),
  });
  return groups;
}

export function claudeSkills(ctx: DiscoveryContext): Discovery<SkillRoot> {
  const seen = new Set<string>();
  const items = skillPaths(ctx).flatMap((group) =>
    skillRoots("claude", group.scope, group.paths, SCAN, seen),
  );
  return {
    items,
    diagnostics: [diagnostic("unsupported", undefined, "plugins", DECLINED.plugins)],
  };
}

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return undefined;
  }
}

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

interface Injection {
  placeholder: string;
  command: string;
}

function injections(body: string): Injection[] {
  const found: Array<Injection & { at: number }> = [];
  for (const match of body.matchAll(INJECTION.block))
    found.push({ placeholder: match[0], command: match[1] as string, at: match.index });
  for (const match of body.matchAll(INJECTION.inline)) {
    const at = match.index + (match[1] as string).length;
    if (found.some((block) => at >= block.at && at < block.at + block.placeholder.length)) continue;
    found.push({
      placeholder: match[0].slice((match[1] as string).length),
      command: match[2] as string,
      at,
    });
  }
  return found.sort((a, b) => a.at - b.at);
}

function bashRules(values: readonly string[], skillDir: string, projectDir: string): string[] {
  return values.flatMap((value) => {
    const rule = parseRule(
      value
        .split(`\${${COMMANDS.variables.skillDir}}`)
        .join(skillDir)
        .split(`\${${COMMANDS.variables.projectDir}}`)
        .join(projectDir),
    );
    if (!rule || rule.tool !== INJECTION.tool) return [];
    return [rule.pattern ?? "*"];
  });
}

function anyMatches(patterns: readonly string[], part: string): boolean {
  return patterns.some((pattern) => pattern === "*" || commandPattern(pattern).test(part));
}

function permissionRules(files: readonly SettingsFile[], key: string): string[] {
  return files.flatMap((file) => {
    const list = asRecord(file.data?.[INJECTION.permissionsKey])?.[key];
    return Array.isArray(list)
      ? list.filter((item): item is string => typeof item === "string")
      : [];
  });
}

function permission(
  command: string,
  allowed: readonly string[],
  files: readonly SettingsFile[],
  skillDir: string,
  projectDir: string,
): "allow" | "deny" | "unknown" {
  const parts = subcommands(command);
  const rules = (key: string) => bashRules(permissionRules(files, key), skillDir, projectDir);
  const refused = [...rules(INJECTION.denyKey), ...rules(INJECTION.askKey)];
  if (refused.length && (parts === undefined || parts.some((part) => anyMatches(refused, part))))
    return "deny";
  const allow = [...bashRules(allowed, skillDir, projectDir), ...rules(INJECTION.allowKey)];
  if (parts === undefined || parts.length === 0) return "unknown";
  return parts.every((part) => anyMatches(allow, part)) ? "allow" : "unknown";
}

function benignExitOne(command: string): boolean {
  const parts = subcommands(command) ?? [];
  const last = (parts.at(-1) ?? "").trim();
  return INJECTION.exitOneCommands.some((name) => last === name || last.startsWith(`${name} `));
}

function runInjected(
  command: string,
  cwd: string,
): Promise<{ code: number | null; output: string }> {
  const win32 = process.platform === "win32";
  const gitBash = process.env[ENV.gitBashPath] || ENV.gitBashDefault;
  const [file, args] = !win32
    ? [INJECTION.shell, ["-c", command]]
    : existsSync(gitBash)
      ? [gitBash, ["-c", command]]
      : [ENV.powershell.win32, [...ENV.powershellArgs, command]];
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(file, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), INJECTION.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: errorMessage(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

async function injectShell(
  body: string,
  ctx: DiscoveryContext,
  scope: Scope,
  allowed: readonly string[],
  skillDir: string,
  context: CommandContext,
  name: string,
): Promise<string> {
  const found = injections(body);
  if (found.length === 0) return body;
  const files = settingsFiles(ctx);
  const disabled =
    scope !== "managed" && resolvedBoolean(files, INJECTION.disableKey)?.value === true;
  let out = "";
  let from = 0;
  for (const item of found) {
    const at = body.indexOf(item.placeholder, from);
    out += body.slice(from, at);
    from = at + item.placeholder.length;
    if (disabled) {
      out += INJECTION.disabledText;
      continue;
    }
    const command = item.command.trim();
    const verdict = permission(command, allowed, files, skillDir, context.launchCwd);
    const permitted =
      verdict === "allow" ||
      (verdict === "unknown" &&
        context.hasUI &&
        (await context.confirm(
          `Run a shell command from /${name}?`,
          `${command}\n\nClaude Code runs it only when allowed-tools or a permission rule allows it.`,
        )));
    if (!permitted) throw new Error(`${INJECTION.permissionFailed} "${item.placeholder}"`);
    const result = await runInjected(command, context.cwd);
    if (result.code !== 0 && !(result.code === 1 && benignExitOne(command)))
      throw new Error(`${INJECTION.commandFailed} "${item.placeholder}": ${result.output.trim()}`);
    out += result.output.replace(/\s+$/, "");
  }
  return out + body.slice(from);
}

export function renderer(
  path: string,
  ctx: DiscoveryContext,
  scope: Scope,
  name: string,
): NonNullable<CommandFile["render"]> {
  return async (args, context) => {
    const text = readText(path);
    if (text === undefined) throw new Error(`${path} can no longer be read`);
    const front = readFrontmatter(ctx.parse, text);
    const declared = fmStringList(front.data, COMMANDS.argumentsKey, /\s+/);
    const names = declared.kind === "ok" ? declared.value.filter(Boolean) : [];
    const allowed = fmStringList(
      front.data,
      INJECTION.allowedToolsKey,
      INJECTION.allowedToolsSplit,
    );
    const rendered = renderArguments(
      front.body,
      args,
      syntax(names, {
        [COMMANDS.variables.sessionId]: context.sessionId,
        [COMMANDS.variables.skillDir]: dirname(path),
        [COMMANDS.variables.projectDir]: context.launchCwd,
      }),
    );
    return injectShell(
      rendered,
      ctx,
      scope,
      allowed.kind === "ok" ? allowed.value.filter(Boolean) : [],
      dirname(path),
      context,
      name,
    );
  };
}

export function claudeCommands(ctx: DiscoveryContext): Discovery<CommandFile> {
  const home = claudeHome(ctx).path;
  const roots: Array<{ scope: Scope; path: string }> = [
    { scope: "user", path: join(home, COMMANDS.userDir) },
  ];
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
      const description = fmString(front.data, COMMANDS.descriptionKey);
      items.push({
        harness: "claude",
        path: file,
        scope: root.scope,
        name,
        description: description.kind === "ok" ? description.value : undefined,
        render: renderer(file, ctx, root.scope, name),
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

export function claudeMcp(ctx: DiscoveryContext): Discovery<McpListing> {
  const items: McpListing[] = [];
  const diagnostics: Diagnostic[] = [];
  const cwd = realOrResolved(ctx.cwd);
  const root = repoRoot(cwd);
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
    if (project)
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
