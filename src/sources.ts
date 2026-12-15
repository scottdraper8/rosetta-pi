import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  agentDir,
  asRecord,
  findRepoRoot,
  isDirectory,
  isFile,
  matchesGlob,
  metaList,
  metaString,
  parseFrontmatter,
  realOrResolved,
} from "./shared.js";

export type RuleOrigin = "claude" | "codex" | "antigravity";
export type RuleTrigger = "always_on" | "model_decision" | "glob" | "manual";

export interface Rule {
  name: string;
  origin: RuleOrigin;
  scope: "project" | "global";
  path: string;
  trigger: RuleTrigger;
  globs: string[];
  description?: string | undefined;
  body: string;
}

const ALWAYS_ON_LIMIT = 40_000;
const SECTION = "rosetta-rules";
const GLOB_TOOLS = new Set(["read", "edit", "write"]);

function codexHome(): string {
  const env = process.env.CODEX_HOME?.trim();
  return env ? resolve(env) : join(homedir(), ".codex");
}

function geminiHome(): string {
  return join(homedir(), ".gemini");
}

export function projectDirs(cwd: string): string[] {
  const start = realOrResolved(cwd);
  const root = findRepoRoot(start);
  if (!root) return [start];
  const dirs: string[] = [];
  let current = start;
  for (;;) {
    dirs.unshift(current);
    if (current === root) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function markdownFiles(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => join(dir, name))
      .filter(isFile);
  } catch {
    return [];
  }
}

function readText(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

function plainRule(
  path: string,
  origin: RuleOrigin,
  scope: Rule["scope"],
  name: string,
): Rule | undefined {
  const text = readText(path);
  if (!text) return undefined;
  const { body } = parseFrontmatter(text);
  return { name, origin, scope, path, trigger: "always_on", globs: [], body: body.trim() || text };
}

function claudeRule(path: string, scope: Rule["scope"]): Rule | undefined {
  const text = readText(path);
  if (!text) return undefined;
  const { meta, body } = parseFrontmatter(text);
  const globs = metaList(meta, "paths");
  return {
    name: basename(path, ".md"),
    origin: "claude",
    scope,
    path,
    trigger: globs.length ? "glob" : "always_on",
    globs,
    description: metaString(meta, "description"),
    body: body.trim(),
  };
}

function parseTrigger(value: string | undefined): RuleTrigger {
  const normalized = (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (normalized === "model_decision" || normalized === "glob" || normalized === "manual")
    return normalized;
  return "always_on";
}

function antigravityRule(path: string, scope: Rule["scope"]): Rule | undefined {
  const text = readText(path);
  if (!text) return undefined;
  const { meta, body } = parseFrontmatter(text);
  const globs = metaList(meta, "globs");
  let trigger = parseTrigger(metaString(meta, "trigger"));
  if (trigger === "glob" && globs.length === 0) trigger = "manual";
  return {
    name: basename(path, ".md"),
    origin: "antigravity",
    scope,
    path,
    trigger,
    globs,
    description: metaString(meta, "description"),
    body: body.trim(),
  };
}

export function discoverRules(cwd: string, includeProject: boolean): Rule[] {
  const found: Rule[] = [];
  const add = (rule: Rule | undefined) => {
    if (rule?.body) found.push(rule);
  };

  const claudeGlobal = join(homedir(), ".claude");
  add(plainRule(join(claudeGlobal, "CLAUDE.md"), "claude", "global", "~/.claude/CLAUDE.md"));
  for (const file of markdownFiles(join(claudeGlobal, "rules"))) add(claudeRule(file, "global"));

  const codex = codexHome();
  const codexOverride = join(codex, "AGENTS.override.md");
  add(
    plainRule(
      isFile(codexOverride) ? codexOverride : join(codex, "AGENTS.md"),
      "codex",
      "global",
      "~/.codex/AGENTS.md",
    ),
  );

  const gemini = geminiHome();
  for (const file of ["GEMINI.md", "AGENTS.md", "config/GEMINI.md", "config/AGENTS.md"]) {
    add(plainRule(join(gemini, file), "antigravity", "global", `~/.gemini/${file}`));
  }
  for (const file of markdownFiles(join(gemini, "config", "rules")))
    add(antigravityRule(file, "global"));

  if (includeProject) {
    for (const dir of projectDirs(cwd)) {
      add(
        plainRule(
          join(dir, ".claude", "CLAUDE.md"),
          "claude",
          "project",
          relativeLabel(cwd, join(dir, ".claude", "CLAUDE.md")),
        ),
      );
      for (const file of markdownFiles(join(dir, ".claude", "rules")))
        add(claudeRule(file, "project"));
      add(
        plainRule(
          join(dir, "GEMINI.md"),
          "antigravity",
          "project",
          relativeLabel(cwd, join(dir, "GEMINI.md")),
        ),
      );
      for (const file of ["AGENTS.md", "GEMINI.md"]) {
        const path = join(dir, ".agents", file);
        add(plainRule(path, "antigravity", "project", relativeLabel(cwd, path)));
      }
      for (const file of markdownFiles(join(dir, ".agents", "rules")))
        add(antigravityRule(file, "project"));
      for (const file of markdownFiles(join(dir, ".agent", "rules")))
        add(antigravityRule(file, "project"));
    }
  }

  const seen = new Set<string>();
  const seenBodies = new Set<string>();
  return found.filter((rule) => {
    const key = realOrResolved(rule.path);
    if (seen.has(key) || seenBodies.has(rule.body)) return false;
    seen.add(key);
    seenBodies.add(rule.body);
    return true;
  });
}

function relativeLabel(cwd: string, path: string): string {
  const rel = relative(realOrResolved(cwd), path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

function displayPath(path: string): string {
  const rel = relative(homedir(), path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? join("~", rel) : path;
}

export function rulesSection(rules: Rule[]): string | undefined {
  const always = rules.filter((rule) => rule.trigger === "always_on");
  const onDemand = rules.filter((rule) => rule.trigger === "model_decision");
  const globbed = rules.filter((rule) => rule.trigger === "glob");
  if (always.length + onDemand.length + globbed.length === 0) return undefined;

  const parts: string[] = [
    "Instructions from other agent harnesses (Claude Code, Codex, Antigravity) that apply to this session.",
  ];
  let budget = ALWAYS_ON_LIMIT;
  for (const rule of always) {
    const header = `## ${rule.name} (${rule.origin}, ${displayPath(rule.path)})`;
    if (rule.body.length > budget) {
      parts.push(`${header}\nOmitted for length. Read ${rule.path} if it is relevant.`);
      continue;
    }
    budget -= rule.body.length;
    parts.push(`${header}\n${rule.body}`);
  }
  if (onDemand.length) {
    parts.push(
      "## Rules to read when relevant",
      ...onDemand.map(
        (rule) => `- ${rule.name}: ${rule.description || "no description"} (read ${rule.path})`,
      ),
    );
  }
  if (globbed.length) {
    parts.push(
      "## Rules for matching files",
      "These are attached automatically when a matching file is read or edited.",
      ...globbed.map((rule) => `- ${rule.name}: ${rule.globs.join(", ")} (${rule.path})`),
    );
  }
  return parts.join("\n\n");
}

export interface ResourcePaths {
  skillPaths: string[];
  promptPaths: string[];
}

export function discoverResourcePaths(cwd: string, includeProject: boolean): ResourcePaths {
  const skills: string[] = [];
  const prompts: string[] = [];
  const claude = join(homedir(), ".claude");
  const gemini = geminiHome();
  skills.push(
    join(claude, "skills"),
    join(codexHome(), "skills"),
    join(gemini, "config", "skills"),
    join(gemini, "antigravity", "skills"),
  );
  prompts.push(join(claude, "commands"), join(codexHome(), "prompts"));
  if (includeProject) {
    for (const dir of projectDirs(cwd)) {
      skills.push(join(dir, ".claude", "skills"), join(dir, ".agent", "skills"));
      prompts.push(join(dir, ".claude", "commands"));
    }
  }
  const unique = (paths: string[]) => [...new Set(paths.filter(isDirectory).map(realOrResolved))];
  return { skillPaths: unique(skills), promptPaths: unique(prompts) };
}

interface McpListing {
  source: string;
  names: string[];
}

function jsonServers(path: string, keys = ["mcpServers", "servers"]): string[] {
  if (!isFile(path)) return [];
  try {
    const parsed = asRecord(JSON.parse(readFileSync(path, "utf8")));
    for (const key of keys) {
      const servers = asRecord(parsed?.[key]);
      if (servers) return Object.keys(servers);
    }
  } catch {
    return [];
  }
  return [];
}

function codexServers(): string[] {
  const path = join(codexHome(), "config.toml");
  if (!isFile(path)) return [];
  try {
    const names = new Set<string>();
    for (const match of readFileSync(path, "utf8").matchAll(
      /^\s*\[mcp_servers\.("?)([^"\].]+)\1\]/gm,
    )) {
      const name = match[2];
      if (name !== undefined) names.add(name);
    }
    return [...names];
  } catch {
    return [];
  }
}

function claudeUserServers(repo: string | undefined): string[] {
  const path = join(homedir(), ".claude.json");
  if (!isFile(path)) return [];
  try {
    const parsed = asRecord(JSON.parse(readFileSync(path, "utf8")));
    const names = new Set(Object.keys(asRecord(parsed?.mcpServers) ?? {}));
    const projects = asRecord(parsed?.projects);
    const project = repo ? asRecord(asRecord(projects?.[repo])?.mcpServers) : undefined;
    for (const name of Object.keys(project ?? {})) names.add(name);
    return [...names];
  } catch {
    return [];
  }
}

export function mcpReport(cwd: string): { pi: Set<string>; others: McpListing[] } {
  const repo = findRepoRoot(cwd);
  const root = repo ?? realOrResolved(cwd);
  const pi = new Set([
    ...jsonServers(join(agentDir(), "mcp.json")),
    ...jsonServers(join(root, ".pi", "mcp.json")),
  ]);
  const gemini = geminiHome();
  const others: McpListing[] = [
    { source: "Claude Code project .mcp.json", names: jsonServers(join(root, ".mcp.json")) },
    { source: "Claude Code ~/.claude.json", names: claudeUserServers(repo) },
    { source: "Codex config.toml", names: codexServers() },
    {
      source: "Antigravity mcp_config.json",
      names: [
        ...new Set([
          ...jsonServers(join(gemini, "config", "mcp_config.json")),
          ...jsonServers(join(gemini, "antigravity", "mcp_config.json")),
          ...jsonServers(join(gemini, "antigravity-cli", "mcp_config.json")),
        ]),
      ],
    },
  ];
  return { pi, others: others.filter((listing) => listing.names.length > 0) };
}

function toolPath(input: Record<string, unknown>): string | undefined {
  const raw = input.path ?? input.file_path;
  if (typeof raw !== "string" || !raw) return undefined;
  return raw.startsWith("@") ? raw.slice(1) : raw;
}

export function registerSources(pi: ExtensionAPI): void {
  let rules: Rule[] = [];
  let attached = new Set<string>();
  const registeredManual = new Set<string>();
  let lastPaths: ResourcePaths = { skillPaths: [], promptPaths: [] };

  const trusted = (ctx: ExtensionContext) => {
    try {
      return ctx.isProjectTrusted();
    } catch {
      return false;
    }
  };

  const registerManualRules = () => {
    for (const rule of rules.filter((candidate) => candidate.trigger === "manual")) {
      const command = `rule-${rule.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}`;
      if (registeredManual.has(command)) continue;
      registeredManual.add(command);
      pi.registerCommand(command, {
        description: rule.description || `Insert the ${rule.origin} rule ${rule.name}`,
        handler: async (args, ctx) => {
          const current = rules.find((candidate) => candidate.path === rule.path) ?? rule;
          ctx.ui.setEditorText(args.trim() ? `${current.body}\n\n${args.trim()}` : current.body);
        },
      });
    }
  };

  pi.on("resources_discover", (event, ctx) => {
    lastPaths = discoverResourcePaths(event.cwd, trusted(ctx));
    return lastPaths;
  });

  pi.on("session_start", (_event, ctx) => {
    attached = new Set();
    rules = discoverRules(ctx.cwd, trusted(ctx));
    registerManualRules();
  });

  pi.on("before_agent_start", (event, ctx) => {
    rules = discoverRules(ctx.cwd, trusted(ctx));
    const sections = event.systemPromptOptions.sections;
    const text = rulesSection(rules);
    if (text) sections[SECTION] = text;
    else delete sections[SECTION];
  });

  pi.on("tool_result", (event, ctx) => {
    if (!GLOB_TOOLS.has(event.toolName) || event.isError) return;
    const raw = toolPath(event.input);
    if (!raw) return;
    const absolute = realOrResolved(isAbsolute(raw) ? raw : resolve(ctx.cwd, raw));
    const root = findRepoRoot(ctx.cwd) ?? realOrResolved(ctx.cwd);
    const rel = relative(root, absolute);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return;
    const matching = rules.filter(
      (rule) =>
        rule.trigger === "glob" &&
        !attached.has(rule.path) &&
        rule.globs.some((glob) => matchesGlob(rel, glob)),
    );
    if (matching.length === 0) return;
    for (const rule of matching) attached.add(rule.path);
    const text = matching
      .map((rule) => `[rosetta] ${rule.origin} rule ${rule.name} applies to ${rel}:\n${rule.body}`)
      .join("\n\n");
    return {
      content: [...event.content, { type: "text" as const, text }],
      ...(event.structuredContent === undefined
        ? {}
        : { structuredContent: event.structuredContent }),
    };
  });

  pi.registerCommand("rosetta", {
    description: "Show what Rosetta loaded from Claude Code, Codex, and Antigravity",
    handler: async (_args, ctx: ExtensionCommandContext) => {
      const current = discoverRules(ctx.cwd, trusted(ctx));
      const paths = discoverResourcePaths(ctx.cwd, trusted(ctx));
      const mcp = mcpReport(ctx.cwd);
      const lines = ["**Rosetta**", ""];
      lines.push(
        `Project sources: ${trusted(ctx) ? "loaded" : "skipped until the project is trusted"}`,
        "",
      );
      lines.push("**Rules**");
      if (current.length === 0) lines.push("- none");
      for (const rule of current) {
        const detail =
          rule.trigger === "glob"
            ? ` ${rule.globs.join(", ")}`
            : rule.trigger === "manual"
              ? " (/rule-…)"
              : "";
        lines.push(
          `- ${rule.trigger}${detail}: ${rule.name} (${rule.origin}, ${displayPath(rule.path)})`,
        );
      }
      lines.push(
        "",
        "**Skill directories**",
        ...(paths.skillPaths.length
          ? paths.skillPaths.map((path) => `- ${displayPath(path)}`)
          : ["- none"]),
      );
      lines.push(
        "",
        "**Prompt directories**",
        ...(paths.promptPaths.length
          ? paths.promptPaths.map((path) => `- ${displayPath(path)}`)
          : ["- none"]),
      );
      if (JSON.stringify(paths) !== JSON.stringify(lastPaths))
        lines.push("", "Run /reload to load directory changes.");
      lines.push("", "**MCP servers in other harnesses**");
      if (mcp.others.length === 0) lines.push("- none");
      for (const listing of mcp.others) {
        const names = listing.names.map((name) =>
          mcp.pi.has(name) ? `${name} (in Pi)` : `${name} (not in Pi)`,
        );
        lines.push(`- ${listing.source}: ${names.join(", ")}`);
      }
      if (mcp.others.some((listing) => listing.names.some((name) => !mcp.pi.has(name)))) {
        lines.push(
          "",
          "Add missing servers with `pi mcp add` or by copying entries into ~/.pi/agent/mcp.json.",
        );
      }
      ctx.ui.setEditorText(lines.join("\n"));
    },
  });
}
