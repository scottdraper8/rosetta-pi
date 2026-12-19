import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { hookReport } from "./hooks/index.js";
import { showPanel } from "./panel.js";
import {
  agentDir,
  asRecord,
  codexHome,
  contentKey,
  displayPath,
  findRepoRoot,
  geminiHome,
  grokHome,
  isDirectory,
  isFile,
  matchesGlob,
  metaList,
  metaString,
  normalizeText,
  parseFrontmatter,
  projectDirs,
  readText,
  realOrResolved,
} from "./shared.js";

export type RuleOrigin = "claude" | "codex" | "antigravity" | "grok";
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

export interface ContextFile {
  path: string;
  content: string;
}

const SECTION = "rosetta-rules";
const GLOB_TOOLS = new Set(["read", "edit", "write"]);
const TRIGGERS = new Set<RuleTrigger>(["always_on", "model_decision", "glob", "manual"]);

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

function parseTrigger(value: string | undefined): RuleTrigger | undefined {
  const normalized = (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_") as RuleTrigger;
  return TRIGGERS.has(normalized) ? normalized : undefined;
}

function antigravityRule(path: string, scope: Rule["scope"]): Rule | undefined {
  const text = readText(path);
  if (!text) return undefined;
  const { meta, body } = parseFrontmatter(text);
  let trigger = parseTrigger(metaString(meta, "trigger"));
  if (!trigger) return undefined;
  const globs = [...metaList(meta, "globs"), ...metaList(meta, "glob")];
  if (trigger === "glob" && globs.length === 0) trigger = "manual";
  return {
    name: basename(path, ".md"),
    origin: "antigravity",
    scope,
    path,
    trigger,
    globs,
    description: metaString(meta, "description") ?? metaString(meta, "summary"),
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
  const codexFile = isFile(codexOverride) ? codexOverride : join(codex, "AGENTS.md");
  add(plainRule(codexFile, "codex", "global", displayPath(codexFile)));

  const gemini = geminiHome();
  for (const file of ["GEMINI.md", "AGENTS.md", "config/GEMINI.md", "config/AGENTS.md"]) {
    add(plainRule(join(gemini, file), "antigravity", "global", `~/.gemini/${file}`));
  }
  for (const file of markdownFiles(join(gemini, "config", "rules")))
    add(antigravityRule(file, "global"));

  for (const file of markdownFiles(join(grokHome(), "rules")))
    add(plainRule(file, "grok", "global", basename(file, ".md")));

  if (includeProject) {
    for (const dir of projectDirs(cwd)) {
      const plain = (path: string, origin: RuleOrigin) =>
        add(plainRule(path, origin, "project", relativeLabel(cwd, path)));
      for (const file of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"])
        plain(join(dir, file), "claude");
      for (const file of markdownFiles(join(dir, ".claude", "rules")))
        add(claudeRule(file, "project"));
      for (const file of ["GEMINI.md", ".agents/AGENTS.md", ".agents/GEMINI.md"])
        plain(join(dir, file), "antigravity");
      for (const file of markdownFiles(join(dir, ".agents", "rules")))
        add(antigravityRule(file, "project"));
      for (const file of markdownFiles(join(dir, ".agent", "rules")))
        add(antigravityRule(file, "project"));
      plain(join(dir, "AGENT.md"), "grok");
      for (const file of markdownFiles(join(dir, ".grok", "rules")))
        add(plainRule(file, "grok", "project", basename(file, ".md")));
    }
  }

  const seen = new Set<string>();
  const seenBodies = new Set<string>();
  return found.filter((rule) => {
    const key = realOrResolved(rule.path);
    const body = normalizeText(rule.body);
    if (seen.has(key) || seenBodies.has(body)) return false;
    seen.add(key);
    seenBodies.add(body);
    return true;
  });
}

export function partitionLoaded(
  rules: Rule[],
  loaded: ContextFile[],
): { kept: Rule[]; skipped: Rule[] } {
  const paths = new Set(loaded.map((file) => realOrResolved(file.path)));
  const bodies = new Set(
    loaded.flatMap((file) => {
      const whole = normalizeText(file.content);
      return [whole, normalizeText(parseFrontmatter(whole).body)];
    }),
  );
  const kept: Rule[] = [];
  const skipped: Rule[] = [];
  for (const rule of rules) {
    const duplicate = paths.has(realOrResolved(rule.path)) || bodies.has(normalizeText(rule.body));
    (duplicate ? skipped : kept).push(rule);
  }
  return { kept, skipped };
}

function relativeLabel(cwd: string, path: string): string {
  const rel = relative(realOrResolved(cwd), path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

export function rulesSection(rules: Rule[]): string | undefined {
  const always = rules.filter((rule) => rule.trigger === "always_on");
  const onDemand = rules.filter((rule) => rule.trigger === "model_decision");
  const globbed = rules.filter((rule) => rule.trigger === "glob");
  if (always.length + onDemand.length + globbed.length === 0) return undefined;

  const parts: string[] = [
    "Instructions from other agent harnesses (Claude Code, Codex, Antigravity, Grok Build) that apply to this session.",
  ];
  for (const rule of always)
    parts.push(`## ${rule.name} (${rule.origin}, ${displayPath(rule.path)})\n${rule.body}`);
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

export interface SkippedResource {
  path: string;
  duplicateOf: string;
}

export interface Resources {
  skillPaths: string[];
  promptPaths: string[];
  skillRoots: string[];
  promptRoots: string[];
  skipped: SkippedResource[];
}

function skillFiles(root: string, depth = 0): string[] {
  if (depth > 4 || !isDirectory(root)) return [];
  const own = join(root, "SKILL.md");
  if (isFile(own)) return [own];
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  return names
    .filter((name) => !name.startsWith(".") && name !== "node_modules")
    .flatMap((name) => skillFiles(join(root, name), depth + 1));
}

function nativeSkillRoots(cwd: string, includeProject: boolean): string[] {
  const roots = [join(agentDir(), "skills"), join(homedir(), ".agents", "skills")];
  if (includeProject) {
    roots.push(join(realOrResolved(cwd), ".pi", "skills"));
    for (const dir of projectDirs(cwd)) roots.push(join(dir, ".agents", "skills"));
  }
  return roots;
}

function nativePromptRoots(cwd: string, includeProject: boolean): string[] {
  const roots = [join(agentDir(), "prompts")];
  if (includeProject) roots.push(join(realOrResolved(cwd), ".pi", "prompts"));
  return roots;
}

function harnessSkillRoots(cwd: string, includeProject: boolean): string[] {
  const roots: string[] = [];
  if (includeProject) {
    for (const dir of projectDirs(cwd).reverse()) {
      roots.push(join(dir, ".claude", "skills"), join(dir, ".grok", "skills"));
      roots.push(join(dir, ".agent", "skills"));
    }
  }
  const gemini = geminiHome();
  roots.push(
    join(homedir(), ".claude", "skills"),
    join(codexHome(), "skills"),
    "/etc/codex/skills",
    join(grokHome(), "skills"),
    join(gemini, "config", "skills"),
    join(gemini, "antigravity-cli", "skills"),
    join(gemini, "skills"),
    join(gemini, "antigravity", "skills"),
  );
  return roots;
}

function harnessPromptRoots(cwd: string, includeProject: boolean): string[] {
  const roots: string[] = [];
  if (includeProject) {
    for (const dir of projectDirs(cwd).reverse()) {
      roots.push(join(dir, ".claude", "commands"), join(dir, ".grok", "commands"));
    }
  }
  roots.push(
    join(homedir(), ".claude", "commands"),
    join(codexHome(), "prompts"),
    join(grokHome(), "commands"),
  );
  return roots;
}

class Deduper {
  readonly paths = new Map<string, string>();
  readonly contents = new Map<string, string>();
  readonly skipped: SkippedResource[] = [];

  seed(file: string): void {
    this.admit(file, false);
  }

  admit(file: string, record = true): boolean {
    const real = realOrResolved(file);
    if (this.paths.has(real)) return false;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return false;
    }
    const key = contentKey(text);
    const earlier = this.contents.get(key);
    if (earlier !== undefined) {
      if (record) this.skipped.push({ path: file, duplicateOf: earlier });
      this.paths.set(real, earlier);
      return false;
    }
    this.paths.set(real, file);
    this.contents.set(key, file);
    return true;
  }
}

function uniqueDirs(paths: string[]): string[] {
  return [...new Set(paths.filter(isDirectory).map(realOrResolved))];
}

export function discoverResources(cwd: string, includeProject: boolean): Resources {
  const skills = new Deduper();
  for (const root of uniqueDirs(nativeSkillRoots(cwd, includeProject)))
    for (const file of skillFiles(root)) skills.seed(file);
  const skillRoots = uniqueDirs(harnessSkillRoots(cwd, includeProject));
  const skillPaths = skillRoots.flatMap((root) =>
    skillFiles(root).filter((file) => skills.admit(file)),
  );

  const prompts = new Deduper();
  for (const root of uniqueDirs(nativePromptRoots(cwd, includeProject)))
    for (const file of markdownFiles(root)) prompts.seed(file);
  const promptRoots = uniqueDirs(harnessPromptRoots(cwd, includeProject));
  const promptPaths = promptRoots.flatMap((root) =>
    markdownFiles(root).filter((file) => prompts.admit(file)),
  );

  return {
    skillPaths,
    promptPaths,
    skillRoots,
    promptRoots,
    skipped: [...skills.skipped, ...prompts.skipped],
  };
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

function tomlServers(path: string): string[] {
  const text = readText(path);
  if (!text) return [];
  const names = new Set<string>();
  for (const match of text.matchAll(/^\s*\[mcp_servers\.("?)([^"\].]+)\1\]/gm)) {
    const name = match[2];
    if (name !== undefined) names.add(name);
  }
  return [...names];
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
    { source: "Codex config.toml", names: tomlServers(join(codexHome(), "config.toml")) },
    {
      source: "Grok Build config.toml",
      names: [
        ...new Set(
          [grokHome(), ...projectDirs(cwd).map((dir) => join(dir, ".grok"))].flatMap((dir) =>
            tomlServers(join(dir, "config.toml")),
          ),
        ),
      ],
    },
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

export function trusted(ctx: ExtensionContext): boolean {
  try {
    return ctx.isProjectTrusted();
  } catch {
    return false;
  }
}

export function registerSources(pi: ExtensionAPI): void {
  let rules: Rule[] = [];
  let contextFiles: ContextFile[] = [];
  let attached = new Set<string>();
  const registeredManual = new Set<string>();
  let lastResources: Resources | undefined;

  const loadRules = (ctx: ExtensionContext) => {
    rules = partitionLoaded(discoverRules(ctx.cwd, trusted(ctx)), contextFiles).kept;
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
    lastResources = discoverResources(event.cwd, trusted(ctx));
    return { skillPaths: lastResources.skillPaths, promptPaths: lastResources.promptPaths };
  });

  pi.on("session_start", (_event, ctx) => {
    attached = new Set();
    loadRules(ctx);
    registerManualRules();
  });

  pi.on("before_agent_start", (event, ctx) => {
    contextFiles = event.systemPromptOptions.contextFiles ?? [];
    loadRules(ctx);
    const sections = event.systemPromptOptions.sections ?? {};
    event.systemPromptOptions.sections = sections;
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
    description: "Show what Rosetta loaded from Claude Code, Codex, Antigravity, and Grok Build",
    handler: async (_args, ctx: ExtensionCommandContext) => {
      const isTrusted = trusted(ctx);
      let loaded = contextFiles;
      try {
        loaded = ctx.getSystemPromptOptions().contextFiles ?? contextFiles;
      } catch {}
      const { kept, skipped } = partitionLoaded(discoverRules(ctx.cwd, isTrusted), loaded);
      const resources = discoverResources(ctx.cwd, isTrusted);
      const mcp = mcpReport(ctx.cwd);
      const lines = ["**Rosetta**", ""];
      lines.push(
        `Project sources: ${isTrusted ? "loaded" : "skipped until the project is trusted"}`,
        "",
      );
      lines.push("**Rules**");
      if (kept.length === 0) lines.push("- none");
      for (const rule of kept) {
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
      if (skipped.length) {
        lines.push(
          "",
          "Skipped because Pi already loads the same file or text:",
          ...skipped.map((rule) => `- ${displayPath(rule.path)}`),
        );
      }
      const counts = (paths: string[], roots: string[]) =>
        roots.map((root) => {
          const count = paths.filter((path) => path.startsWith(`${root}${sep}`)).length;
          return `- ${displayPath(root)}: ${count}`;
        });
      lines.push(
        "",
        "**Skill directories**",
        ...(resources.skillRoots.length
          ? counts(resources.skillPaths, resources.skillRoots)
          : ["- none"]),
        "",
        "**Prompt directories**",
        ...(resources.promptRoots.length
          ? counts(resources.promptPaths, resources.promptRoots)
          : ["- none"]),
      );
      if (resources.skipped.length) {
        lines.push(
          "",
          "Skipped duplicates:",
          ...resources.skipped.map(
            (item) => `- ${displayPath(item.path)} (same as ${displayPath(item.duplicateOf)})`,
          ),
        );
      }
      if (
        lastResources &&
        (JSON.stringify(resources.skillPaths) !== JSON.stringify(lastResources.skillPaths) ||
          JSON.stringify(resources.promptPaths) !== JSON.stringify(lastResources.promptPaths))
      )
        lines.push("", "Run /reload to load skill and prompt changes.");
      lines.push("", ...hookReport(ctx.cwd, isTrusted));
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
      await showPanel(ctx, lines);
    },
  });
}
