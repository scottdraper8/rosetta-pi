import { readFileSync } from "node:fs";
import { basename, dirname, extname, relative, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";
import type { AgentsState } from "./agents.js";
import { foldersBelow } from "./harnesses/common/walk.js";
import type {
  CommandFile,
  Diagnostic,
  Discovery,
  FileAccess,
  Harness,
  HookHandler,
  RuleSource,
  Scope,
  SkillFile,
  SkillRoot,
} from "./harnesses/types.js";
import { describeHandler, discoverHooks, type HookEngine } from "./hooks/engine.js";
import { diagnosticLine, hookReport, trustLines } from "./hooks/report.js";
import {
  commandKey,
  hookKey,
  type ImportItem,
  readSelection,
  ruleKey,
  type Selection,
  skillKey,
} from "./imports.js";
import { importLines, showImports } from "./imports-panel.js";
import { showPanel } from "./panel.js";
import { parsers } from "./parse.js";
import { discoveryContext, piCommandFiles, resolvePiPath } from "./pi.js";
import { scanSkills } from "./scan.js";
import { contentKey, displayPath, errorMessage, normalizeText, realOrResolved } from "./shared.js";
import { readTrust, saveTrust } from "./trust.js";

const SECTION = "rosetta-rules";
const LAZY_SKILL_ACCESS = "rosetta-lazy-skill-access";
const SKILL_COMMAND = "skill:";
const GLOB_TOOLS = new Set(["read", "edit", "write"]);
const SCOPE_RANK: Record<Scope, number> = { managed: 0, user: 1, project: 2 };

export interface ContextFile {
  path: string;
  content: string;
}

function collect<T>(
  harness: Harness,
  what: string,
  read: () => Discovery<T>,
): { items: T[]; diagnostics: Diagnostic[] } {
  try {
    const found = read();
    return { items: [...found.items], diagnostics: [...found.diagnostics] };
  } catch (error) {
    return {
      items: [],
      diagnostics: [
        {
          harness: harness.id,
          kind: "invalid",
          path: undefined,
          subject: undefined,
          message: `${what} discovery failed: ${errorMessage(error)}`,
        },
      ],
    };
  }
}

function targetText(harness: Harness): string {
  const { product, version, route } = harness.target;
  return [product, version, route].filter(Boolean).join(" ");
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export interface RuleSet {
  kept: RuleSource[];
  skipped: Array<{ rule: RuleSource; reason: string }>;
  /** Rules the user turned off in /rosetta. */
  off: RuleSource[];
  diagnostics: Diagnostic[];
}

const ON_ACCESS_FOLDERS = 5000;

export const OFF_REASON = "turned off in /rosetta";

export function collectRules(
  harnesses: readonly Harness[],
  cwd: string,
  contextFiles: readonly ContextFile[],
  selection: Selection = readSelection(),
): RuleSet {
  const all: Array<{ rule: RuleSource; registry: number; order: number }> = [];
  const diagnostics: Diagnostic[] = [];
  for (const [registry, harness] of harnesses.entries()) {
    const found = collect(harness, "rule", () => harness.rules(discoveryContext(cwd)));
    diagnostics.push(...found.diagnostics);
    for (const [order, rule] of found.items.entries()) all.push({ rule, registry, order });
  }
  all.sort(
    (a, b) =>
      SCOPE_RANK[a.rule.scope] - SCOPE_RANK[b.rule.scope] ||
      a.registry - b.registry ||
      a.order - b.order,
  );
  const loadedPaths = new Set(contextFiles.map((file) => realOrResolved(file.path)));
  const loadedBodies = new Set(
    contextFiles.flatMap((file) => [
      normalizeText(file.content),
      normalizeText(parsers.frontmatter(file.content).body),
    ]),
  );
  const seenPaths = new Map<string, RuleSource>();
  const seenBodies = new Map<string, RuleSource>();
  const kept: RuleSource[] = [];
  const skipped: RuleSet["skipped"] = [];
  const off: RuleSource[] = [];
  for (const { rule } of all) {
    const path = realOrResolved(rule.path);
    const body = normalizeText(rule.body);
    if (!body) continue;
    if (!selection.on(ruleKey(rule.path), false)) {
      off.push(rule);
      continue;
    }
    if (loadedPaths.has(path) || loadedBodies.has(body)) {
      skipped.push({ rule, reason: "Pi already loads the same file or text" });
      continue;
    }
    const earlier = seenPaths.get(path) ?? seenBodies.get(body);
    if (earlier) {
      skipped.push({ rule, reason: `same as ${displayPath(earlier.path)}` });
      continue;
    }
    seenPaths.set(path, rule);
    seenBodies.set(body, rule);
    kept.push(rule);
  }
  return { kept, skipped, off, diagnostics };
}

/** A hook's command with each path cut to its file name, then the event and matcher it runs on. */
function hookName(handler: HookHandler): string {
  const command = handler.command
    .trim()
    .split(/\s+/)
    .map((word) => (word.includes("/") ? basename(word.replace(/^['"]|['"]$/g, "")) : word))
    .join(" ");
  const matcher = handler.matcher?.trim() ? ` ${handler.matcher.trim()}` : "";
  return `${command} on ${handler.nativeEvent}${matcher}`;
}

function harnessName(harnesses: readonly Harness[], id: Harness["id"]): string {
  return harnesses.find((harness) => harness.id === id)?.label ?? id;
}

function harnessLabel(harnesses: readonly Harness[], rule: RuleSource): string {
  return harnessName(harnesses, rule.harness);
}

export function ruleCommand(rule: RuleSource): string {
  return `rule-${rule.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}`;
}

export function rulesSection(
  harnesses: readonly Harness[],
  rules: readonly RuleSource[],
): string | undefined {
  const always = rules.filter((rule) => rule.trigger.kind === "always");
  const onDemand = rules.filter((rule) => rule.trigger.kind === "model_decision");
  const globbed = rules.filter((rule) => rule.trigger.kind === "glob");
  if (always.length + onDemand.length + globbed.length === 0) return undefined;
  const names = harnesses.map((harness) => harness.label).join(", ");
  const parts: string[] = [
    `Instructions from other agent harnesses (${names}) that apply to this session.`,
  ];
  for (const rule of always)
    parts.push(
      `## ${rule.name} (${harnessLabel(harnesses, rule)}, ${displayPath(rule.path)})\n${rule.body}`,
    );
  if (onDemand.length)
    parts.push(
      "## Rules to read when relevant",
      ...onDemand.map(
        (rule) => `- ${rule.name}: ${rule.description || "no description"} (read ${rule.path})`,
      ),
    );
  if (globbed.length)
    parts.push(
      "## Rules for matching files",
      "These are attached automatically when a matching file is read or edited.",
      ...globbed.map((rule) => {
        const globs = rule.trigger.kind === "glob" ? rule.trigger.globs.join(", ") : "";
        return `- ${rule.name}: ${globs} (${rule.path})`;
      }),
    );
  return parts.join("\n\n");
}

class Deduper {
  private readonly paths = new Map<string, string>();
  private readonly contents = new Map<string, string>();
  readonly skipped: Array<{ path: string; duplicateOf: string }> = [];

  seed(file: string): void {
    this.admit(file, false);
  }

  admit(file: string, record = true): boolean {
    const real = realOrResolved(file);
    const earlierPath = this.paths.get(real);
    if (earlierPath !== undefined) return false;
    const text = readFile(file);
    if (text === undefined) return false;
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

export interface Resources {
  skillPaths: string[];
  promptPaths: string[];
  commands: CommandFile[];
  roots: Array<{ root: SkillRoot; count: number; off: number }>;
  withheldRoots: SkillRoot[];
  withheldCommands: CommandFile[];
  skipped: Array<{ path: string; duplicateOf: string }>;
  /** Every skill and command found, whether it loads or not. */
  items: ImportItem[];
  /** The skills and commands left out because they are off in /rosetta. */
  off: ImportItem[];
  diagnostics: Diagnostic[];
}

const WAITS_FOR_TRUST = "waits for project trust";

function skillName(file: string): string {
  const front = parsers.frontmatter(readFile(file) ?? "");
  const name = front.data?.ok ? front.data.value.name : undefined;
  return typeof name === "string" && name.trim() ? name.trim() : basename(dirname(file));
}

export function discoverResources(
  harnesses: readonly Harness[],
  cwd: string,
  trusted: boolean,
  piSkills: readonly string[],
  piPrompts: readonly string[],
  selection: Selection = readSelection(),
): Resources {
  const skills = new Deduper();
  for (const file of piSkills) skills.seed(file);
  const prompts = new Deduper();
  for (const file of piPrompts) prompts.seed(file);
  const resources: Resources = {
    skillPaths: [],
    promptPaths: [],
    commands: [],
    roots: [],
    withheldRoots: [],
    withheldCommands: [],
    skipped: [],
    items: [],
    off: [],
    diagnostics: [],
  };
  const ctx = discoveryContext(cwd);
  for (const harness of harnesses) {
    const roots = collect(harness, "skill", () => harness.skills(ctx));
    resources.diagnostics.push(...roots.diagnostics);
    for (const root of roots.items) {
      const files = scanSkills(root.path, root.scan);
      const held = root.scope === "project" && !trusted;
      const chosen = files.filter((file) => {
        const item: ImportItem = {
          key: skillKey(file),
          kind: "skill",
          harness: root.harness,
          name: skillName(file),
          path: file,
          scope: root.scope,
          bundled: root.bundled === true,
          ...(held ? { held: WAITS_FOR_TRUST } : {}),
        };
        resources.items.push(item);
        if (selection.on(item.key, item.bundled)) return true;
        resources.off.push(item);
        return false;
      });
      if (held) {
        if (chosen.length) resources.withheldRoots.push(root);
        continue;
      }
      const admitted = chosen.filter((file) => skills.admit(file));
      resources.skillPaths.push(...admitted);
      resources.roots.push({ root, count: admitted.length, off: files.length - chosen.length });
    }
    const commands = collect(harness, "command", () => harness.commands(ctx));
    resources.diagnostics.push(...commands.diagnostics);
    for (const command of commands.items) {
      const held = command.scope === "project" && !trusted;
      const item: ImportItem = {
        key: commandKey(command.path),
        kind: "command",
        harness: command.harness,
        name: command.name,
        path: command.path,
        scope: command.scope,
        bundled: false,
        ...(held ? { held: WAITS_FOR_TRUST } : {}),
      };
      resources.items.push(item);
      if (!selection.on(item.key, false)) {
        resources.off.push(item);
        continue;
      }
      if (held) {
        resources.withheldCommands.push(command);
        continue;
      }
      if (!prompts.admit(command.path)) continue;
      const fileName = basename(command.path, extname(command.path));
      if (!command.render && command.name === fileName) resources.promptPaths.push(command.path);
      else resources.commands.push(command);
    }
  }
  resources.skipped.push(...skills.skipped, ...prompts.skipped);
  return resources;
}

function commandCompletions(
  current: AutocompleteProvider,
  commands: ReadonlyMap<string, CommandFile>,
  extra: () => ReadonlyArray<readonly [string, CommandFile]> = () => [],
): AutocompleteProvider {
  return {
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      const base = await current.getSuggestions(lines, cursorLine, cursorCol, options);
      const typed = (lines[cursorLine] ?? "").slice(0, cursorCol).trimStart();
      if (options.force || !typed.startsWith("/") || typed.includes(" ")) return base;
      const query = typed.slice(1).toLowerCase();
      const known = new Set(base?.items.map((item) => item.value));
      const ours: AutocompleteItem[] = [];
      for (const [name, command] of [...commands, ...extra()])
        if (!known.has(name) && name.toLowerCase().includes(query))
          ours.push({
            value: name,
            label: name,
            description: command.description ?? `${command.harness} command`,
          });
      if (ours.length === 0) return base;
      return { prefix: typed, items: [...(base?.items ?? []), ...ours] };
    },
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) =>
      current.applyCompletion(lines, cursorLine, cursorCol, item, prefix),
    shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) =>
      current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true,
  };
}

export interface SourcesState {
  withheld(ctx: ExtensionContext): string[];
}

export function registerSources(
  pi: ExtensionAPI,
  harnesses: readonly Harness[],
  hooks: HookEngine,
  agents?: AgentsState,
): SourcesState {
  let rules: RuleSource[] = [];
  let contextFiles: ContextFile[] = [];
  let attached = new Set<string>();
  let accessRules: RuleSource[] = [];
  let accessDiagnostics: Diagnostic[] = [];
  let resources: Resources | undefined;
  let lateSkipped: Array<{ path: string; duplicateOf: string }> = [];
  let launchCwd = "";
  let lazySkills: SkillFile[] = [];
  let lazySeen = new Set<string>();
  const registered = new Set<string>();
  const commandFiles = new Map<string, CommandFile>();
  const manualRules = new Map<string, RuleSource>();

  const trusted = (ctx: ExtensionContext) => readTrust(ctx.cwd).state === "trusted";

  const loadRules = (ctx: ExtensionContext) => {
    rules = collectRules(harnesses, ctx.cwd, contextFiles).kept;
    manualRules.clear();
    for (const rule of rules.filter((candidate) => candidate.trigger.kind === "manual"))
      if (!manualRules.has(ruleCommand(rule))) manualRules.set(ruleCommand(rule), rule);
    for (const [command, rule] of manualRules) {
      if (registered.has(command)) continue;
      registered.add(command);
      pi.registerCommand(command, {
        description:
          rule.description || `Insert the ${harnessLabel(harnesses, rule)} rule ${rule.name}`,
        handler: async (args, commandCtx) => {
          const current = manualRules.get(command);
          if (!current) {
            commandCtx.ui.notify(`The rule behind /${command} is no longer present.`, "warning");
            return;
          }
          commandCtx.ui.setEditorText(
            args.trim() ? `${current.body}\n\n${args.trim()}` : current.body,
          );
        },
      });
    }
  };

  const setCommands = (commands: readonly CommandFile[]) => {
    commandFiles.clear();
    const taken = new Set<string>();
    try {
      for (const command of pi.getCommands()) taken.add(command.name);
    } catch {}
    for (const command of [...commands, ...lazySkills])
      if (!taken.has(command.name) && !commandFiles.has(command.name))
        commandFiles.set(command.name, command);
  };

  const noteAccessProblems = (problems: readonly Diagnostic[]) => {
    for (const problem of problems)
      if (
        !accessDiagnostics.some(
          (known) => diagnosticLine(known, harnesses) === diagnosticLine(problem, harnesses),
        )
      )
        accessDiagnostics.push(problem);
  };

  const loadSkillsOnAccess = (
    ctx: ExtensionContext,
    access: FileAccess,
    record = true,
  ): string[] => {
    const texts: string[] = [];
    const eager = new Set((resources?.skillPaths ?? []).map(realOrResolved));
    const selection = readSelection();
    for (const harness of harnesses) {
      if (!harness.skillsOnAccess) continue;
      const found = collect(
        harness,
        "on-access skill",
        () =>
          harness.skillsOnAccess?.(discoveryContext(ctx.cwd), access) ?? {
            items: [],
            diagnostics: [],
          },
      );
      noteAccessProblems(found.diagnostics);
      const isTrusted = found.items.length > 0 && trusted(ctx);
      const added: SkillFile[] = [];
      for (const skill of found.items) {
        const key = realOrResolved(skill.path);
        if (lazySeen.has(key) || eager.has(key)) continue;
        if (skill.scope === "project" && !isTrusted) continue;
        if (!selection.on(skillKey(skill.path), false)) continue;
        lazySeen.add(key);
        const taken = new Set([...commandFiles.keys(), ...lazySkills.map((known) => known.name)]);
        try {
          for (const command of pi.getCommands())
            taken.add(
              command.source === "skill" ? command.name.replace(/^skill:/, "") : command.name,
            );
        } catch {}
        const clash = taken.has(skill.name);
        const name = clash ? skill.qualifiedName : skill.name;
        if (taken.has(name)) continue;
        const loaded = {
          ...skill,
          name,
          description:
            clash && skill.directory
              ? `${skill.description || "no description"} (for files in ${skill.directory})`
              : skill.description,
        };
        lazySkills.push(loaded);
        commandFiles.set(name, loaded);
        added.push(loaded);
      }
      if (added.length) {
        if (record)
          try {
            pi.appendEntry(LAZY_SKILL_ACCESS, {
              toolName: access.toolName,
              input: access.input,
              output: access.output,
            });
          } catch {}
        texts.push(
          [
            `[rosetta] ${harness.label} skills for this folder are now available. Read a skill's file when the task matches its description; the user can run one as /<name> or /${SKILL_COMMAND}<name>.`,
            ...added.map(
              (skill) =>
                `- ${skill.name}: ${skill.description || "no description"} (${displayPath(skill.path)})`,
            ),
            ...added.flatMap((skill) => {
              const base = found.items.find((item) => item.path === skill.path)?.name;
              return base !== undefined && base !== skill.name
                ? [
                    `${base} also names an earlier skill; use ${skill.name} instead when the files you work on are in ${skill.directory ?? "its folder"}.`,
                  ]
                : [];
            }),
          ].join("\n"),
        );
      }
    }
    return texts;
  };

  let replayPending = false;
  const replayLazySkills = (ctx: ExtensionContext) => {
    if (!replayPending || !resources) return;
    replayPending = false;
    let entries: unknown[] = [];
    try {
      entries = ctx.sessionManager.getEntries();
    } catch {}
    for (const entry of entries) {
      const record = entry as { type?: string; customType?: string; data?: unknown };
      if (record.type !== "custom" || record.customType !== LAZY_SKILL_ACCESS) continue;
      const data = record.data as {
        toolName?: unknown;
        input?: unknown;
        output?: unknown;
      };
      if (typeof data?.toolName !== "string" || typeof data.output !== "string") continue;
      loadSkillsOnAccess(
        ctx,
        {
          toolName: data.toolName,
          input: (data.input ?? {}) as Record<string, unknown>,
          output: data.output,
          resolvePath: (raw) => resolvePiPath(raw, ctx.cwd),
          contextWindow: ctx.model?.contextWindow,
          model: ctx.model?.id,
        },
        false,
      );
    }
  };

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension" || !event.text.startsWith("/")) return undefined;
    const space = event.text.indexOf(" ");
    const name = space === -1 ? event.text.slice(1) : event.text.slice(1, space);
    const lazy = name.startsWith(SKILL_COMMAND)
      ? lazySkills.find((skill) => skill.name === name.slice(SKILL_COMMAND.length))
      : undefined;
    const command = lazy ?? commandFiles.get(name);
    if (!command) return undefined;
    const args = space === -1 ? "" : event.text.slice(space + 1);
    try {
      const text = command.render
        ? await command.render(args, {
            sessionId: ctx.sessionManager.getSessionId(),
            cwd: ctx.cwd,
            launchCwd,
          })
        : `${readFile(command.path) ?? ""}${args.trim() ? `\n\n${args.trim()}` : ""}`;
      return { action: "transform" as const, text };
    } catch (error) {
      ctx.ui.notify(`/${name} could not be rendered: ${errorMessage(error)}`, "error");
      return { action: "handled" as const };
    }
  });

  pi.on("session_start", async (event, ctx) => {
    for (const skill of lazySkills)
      if (commandFiles.get(skill.name) === skill) commandFiles.delete(skill.name);
    lazySkills = [];
    lazySeen = new Set();
    attached = new Set();
    accessRules = [];
    accessDiagnostics = [];
    lateSkipped = [];
    launchCwd = realOrResolved(ctx.cwd);
    for (const harness of harnesses)
      try {
        await harness.consent?.(discoveryContext(ctx.cwd), {
          hasUI: ctx.hasUI,
          confirm: (title, message) => ctx.ui.confirm(title, message),
        });
      } catch {}
    loadRules(ctx);
    replayPending = event.reason === "reload";
    replayLazySkills(ctx);
    if (ctx.hasUI)
      ctx.ui.addAutocompleteProvider((current) =>
        commandCompletions(current, commandFiles, () =>
          lazySkills.map((skill) => [`${SKILL_COMMAND}${skill.name}`, skill] as const),
        ),
      );
  });

  pi.on("resources_discover", (event, ctx) => {
    const native = piCommandFiles(pi);
    resources = discoverResources(
      harnesses,
      event.cwd,
      trusted(ctx),
      native.skills,
      native.prompts,
    );
    setCommands(resources.commands);
    replayLazySkills(ctx);
    return { skillPaths: resources.skillPaths, promptPaths: resources.promptPaths };
  });

  pi.on("before_agent_start", (event, ctx) => {
    contextFiles = event.systemPromptOptions.contextFiles ?? [];
    loadRules(ctx);
    const sections = event.systemPromptOptions.sections;
    const text = rulesSection(harnesses, rules);
    if (text) sections[SECTION] = text;
    else delete sections[SECTION];
    const ours = new Set((resources?.skillPaths ?? []).map(realOrResolved));
    const skills = event.systemPromptOptions.skills;
    if (!skills) return;
    if (ours.size) {
      const native = new Deduper();
      for (const skill of skills)
        if (!ours.has(realOrResolved(skill.filePath))) native.seed(skill.filePath);
      const keep = skills.filter((skill) => {
        if (!ours.has(realOrResolved(skill.filePath))) return true;
        return native.admit(skill.filePath);
      });
      if (keep.length !== skills.length) {
        lateSkipped = native.skipped;
        event.systemPromptOptions.skills = keep;
      }
    }
    if (lazySkills.length)
      event.systemPromptOptions.skills = [
        ...(event.systemPromptOptions.skills ?? []),
        ...lazySkills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          filePath: skill.path,
          baseDir: dirname(skill.path),
          sourceInfo: {
            path: skill.path,
            source: `rosetta:${skill.harness}`,
            scope: skill.scope === "project" ? ("project" as const) : ("user" as const),
            origin: "top-level" as const,
            baseDir: dirname(skill.path),
          },
          disableModelInvocation: !skill.modelInvocable,
        })),
      ];
  });

  pi.on("tool_result", (event, ctx) => {
    if (event.isError) return undefined;
    const input = event.input as Record<string, unknown>;
    const texts: string[] = [];
    const first = (rule: RuleSource) => {
      const key = realOrResolved(rule.path);
      if (attached.has(key)) return false;
      attached.add(key);
      return true;
    };
    const access: FileAccess = {
      toolName: event.toolName,
      input,
      output: event.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
      resolvePath: (raw) => resolvePiPath(raw, ctx.cwd),
      contextWindow: ctx.model?.contextWindow,
      model: ctx.model?.id,
    };
    const loaded = new Set(contextFiles.map((file) => normalizeText(file.content)));
    const selection = readSelection();
    for (const harness of harnesses) {
      const found = collect(harness, "on-access rule", () =>
        harness.rulesOnAccess(discoveryContext(ctx.cwd), access),
      );
      noteAccessProblems(found.diagnostics);
      for (const rule of found.items) {
        if (!selection.on(ruleKey(rule.path), false)) continue;
        if (!normalizeText(rule.body) || loaded.has(normalizeText(rule.body)) || !first(rule))
          continue;
        accessRules.push(rule);
        texts.push(
          `[rosetta] ${harnessLabel(harnesses, rule)} instructions from ${displayPath(rule.path)}:\n${rule.body}`,
        );
      }
    }
    if (GLOB_TOOLS.has(event.toolName) && typeof input.path === "string" && input.path) {
      const absolute = resolvePiPath(input.path, ctx.cwd);
      for (const rule of rules) {
        if (rule.trigger.kind !== "glob") continue;
        let matches = false;
        try {
          matches = rule.trigger.matches(absolute);
        } catch {}
        if (matches && first(rule))
          texts.push(
            `[rosetta] ${harnessLabel(harnesses, rule)} rule ${rule.name} applies to ${displayPath(absolute)}:\n${rule.body}`,
          );
      }
    }
    texts.push(...loadSkillsOnAccess(ctx, access));
    if (texts.length === 0) return undefined;
    return {
      content: [...event.content, { type: "text" as const, text: texts.join("\n\n") }],
      ...(event.structuredContent === undefined
        ? {}
        : { structuredContent: event.structuredContent }),
    };
  });

  const panel = async (ctx: ExtensionCommandContext) => {
    let loaded = contextFiles;
    try {
      loaded = ctx.getSystemPromptOptions().contextFiles ?? contextFiles;
    } catch {}
    const isTrusted = trusted(ctx);
    const ruleSet = collectRules(harnesses, ctx.cwd, loaded);
    const native = piCommandFiles(pi);
    const fresh = discoverResources(harnesses, ctx.cwd, isTrusted, native.skills, native.prompts);
    const hookState = discoverHooks(harnesses, ctx.cwd, ctx.hasUI);
    const lines = [
      "**Rosetta**",
      "",
      ...trustLines(hookState.trust),
      "Run /rosetta to choose which skills, commands, rules, hooks and agents load.",
      "",
    ];
    lines.push("**Harnesses**");
    if (harnesses.length === 0) lines.push("- none");
    for (const harness of harnesses) {
      const target = targetText(harness);
      let home = "";
      try {
        const resolved = harness.home(discoveryContext(ctx.cwd));
        home = ` · ${displayPath(resolved.path)}${resolved.usable ? "" : ` (unusable: ${resolved.problem ?? "unknown"})`}`;
      } catch (error) {
        home = ` · home unknown: ${errorMessage(error)}`;
      }
      lines.push(`- ${harness.label}${target ? ` (targets ${target})` : ""}${home}`);
    }
    lines.push("", "**Rules**");
    if (ruleSet.kept.length === 0) lines.push("- none");
    for (const rule of ruleSet.kept) {
      const trigger = rule.trigger;
      const detail =
        trigger.kind === "glob"
          ? ` ${trigger.globs.join(", ")}`
          : trigger.kind === "manual"
            ? ` (/${ruleCommand(rule)})`
            : "";
      lines.push(
        `- ${trigger.kind}${detail}: ${rule.name} (${harnessLabel(harnesses, rule)}, ${displayPath(rule.path)})`,
      );
    }
    if (accessRules.length)
      lines.push(
        "",
        "Loaded on file access this session:",
        ...accessRules.map(
          (rule) => `- ${rule.name} (${harnessLabel(harnesses, rule)}, ${displayPath(rule.path)})`,
        ),
      );
    const rulesSkipped = [
      ...ruleSet.skipped.map(({ rule, reason }) => `- ${displayPath(rule.path)}: ${reason}`),
      ...ruleSet.off.map((rule) => `- ${displayPath(rule.path)}: ${OFF_REASON}`),
    ];
    if (rulesSkipped.length) lines.push("", "Rules skipped:", ...rulesSkipped);
    lines.push("", "**Skill directories**");
    if (fresh.roots.length === 0) lines.push("- none");
    for (const { root, count, off } of fresh.roots) {
      const notes = [
        ...(root.bundled ? [`bundled with ${harnessName(harnesses, root.harness)}`] : []),
        ...(off ? [`${off} ${OFF_REASON}`] : []),
      ];
      lines.push(
        `- ${root.harness} ${root.scope}: ${displayPath(root.path)}: ${count}${notes.length ? ` (${notes.join("; ")})` : ""}`,
      );
    }
    for (const root of fresh.withheldRoots)
      lines.push(
        `- ${root.harness} ${root.scope}: ${displayPath(root.path)} (not loaded until the project is trusted)`,
      );
    lines.push("", "**Commands**");
    const commandLines = [
      ...fresh.promptPaths.map(
        (path) => `- /${basename(path, extname(path))} (${displayPath(path)})`,
      ),
      ...fresh.commands.map(
        (command) => `- /${command.name} (${command.harness}, ${displayPath(command.path)})`,
      ),
      ...fresh.withheldCommands.map(
        (command) =>
          `- /${command.name} (${command.harness}, ${displayPath(command.path)}) (not loaded until the project is trusted)`,
      ),
      ...fresh.off
        .filter((item) => item.kind === "command")
        .map(
          (item) => `- /${item.name} (${item.harness}, ${displayPath(item.path)}) (${OFF_REASON})`,
        ),
    ];
    lines.push(...(commandLines.length ? commandLines : ["- none"]));
    const skipped = [...fresh.skipped, ...lateSkipped];
    if (skipped.length)
      lines.push(
        "",
        "Skipped duplicates:",
        ...skipped.map(
          (item) => `- ${displayPath(item.path)} (same as ${displayPath(item.duplicateOf)})`,
        ),
      );
    if (
      resources &&
      (JSON.stringify(fresh.skillPaths) !== JSON.stringify(resources.skillPaths) ||
        JSON.stringify(fresh.promptPaths) !== JSON.stringify(resources.promptPaths))
    )
      lines.push("", "Run /reload to load skill and command changes.");
    lines.push("", ...hookReport(hookState, hooks.runtimeDiagnostics(), harnesses));
    if (agents) lines.push("", ...agents.lines());
    const problems = [
      ...ruleSet.diagnostics,
      ...accessDiagnostics,
      ...fresh.diagnostics,
      ...(agents?.diagnostics() ?? []),
    ];
    if (problems.length)
      lines.push(
        "",
        "**Discovery problems**",
        ...problems.map((item) => diagnosticLine(item, harnesses)),
      );
    await showPanel(ctx, lines);
  };

  const onAccessItems = (
    ctx: ExtensionCommandContext,
    isTrusted: boolean,
  ): { items: ImportItem[]; notes: string[] } => {
    const inventories = harnesses.filter((harness) => harness.inventoryOnAccess);
    if (inventories.length === 0) return { items: [], notes: [] };
    const walk = foldersBelow(ctx.cwd, ON_ACCESS_FOLDERS);
    const base = realOrResolved(ctx.cwd);
    const items: ImportItem[] = [];
    for (const harness of inventories) {
      const found = collect(harness, "on-access inventory", () => ({
        items: harness.inventoryOnAccess?.(discoveryContext(ctx.cwd), walk.dirs) ?? [],
        diagnostics: [],
      }));
      for (const { folder, rules, skills } of found.items) {
        const detail = `loads once a file in ${relative(base, folder).split(sep).join("/")}/ is used`;
        for (const rule of rules)
          items.push({
            key: ruleKey(rule.path),
            kind: "rule",
            harness: rule.harness,
            name: rule.name,
            path: rule.path,
            scope: rule.scope,
            bundled: false,
            detail,
          });
        for (const skill of skills)
          items.push({
            key: skillKey(skill.path),
            kind: "skill",
            harness: skill.harness,
            name: skill.name,
            path: skill.path,
            scope: skill.scope,
            bundled: false,
            detail,
            ...(skill.scope === "project" && !isTrusted ? { held: WAITS_FOR_TRUST } : {}),
          });
      }
    }
    const notes = walk.truncated
      ? [
          `Only the first ${ON_ACCESS_FOLDERS.toLocaleString("en-US")} folders below the working directory were searched for rules and skills that load once a file there is used; ones further down are not listed.`,
        ]
      : [];
    return { items, notes };
  };

  const importItems = (ctx: ExtensionCommandContext): { items: ImportItem[]; notes: string[] } => {
    let loaded = contextFiles;
    try {
      loaded = ctx.getSystemPromptOptions().contextFiles ?? contextFiles;
    } catch {}
    const isTrusted = trusted(ctx);
    const native = piCommandFiles(pi);
    const fresh = discoverResources(harnesses, ctx.cwd, isTrusted, native.skills, native.prompts);
    const ruleSet = collectRules(harnesses, ctx.cwd, loaded);
    const hookState = discoverHooks(harnesses, ctx.cwd, ctx.hasUI);
    const rule = (item: RuleSource): ImportItem => ({
      key: ruleKey(item.path),
      kind: "rule",
      harness: item.harness,
      name: item.name,
      path: item.path,
      scope: item.scope,
      bundled: false,
    });
    const hook = (handler: HookHandler, held?: string): ImportItem => ({
      key: hookKey(handler),
      kind: "hook",
      harness: handler.harness,
      name: hookName(handler),
      path: handler.source,
      scope: handler.scope,
      bundled: false,
      detail: describeHandler(handler),
      ...(held ? { held } : {}),
    });
    const onAccess = onAccessItems(ctx, isTrusted);
    const items = [
      ...fresh.items,
      ...[...ruleSet.kept, ...ruleSet.off].map(rule),
      ...hookState.harnesses.flatMap((found) => [
        ...found.handlers.map((handler) => hook(handler)),
        ...found.withheld.map((handler) => hook(handler, WAITS_FOR_TRUST)),
        ...found.off.map((handler) => hook(handler)),
      ]),
      ...(agents?.items(ctx) ?? []),
    ];
    const known = new Set(items.map((item) => item.key));
    return {
      items: [...items, ...onAccess.items.filter((item) => !known.has(item.key))],
      notes: onAccess.notes,
    };
  };

  const imports = async (ctx: ExtensionCommandContext) => {
    const { items, notes } = importItems(ctx);
    const label = (id: Harness["id"]) => harnessName(harnesses, id);
    if (ctx.mode !== "tui") {
      await showPanel(ctx, importLines(items, label, notes));
      return;
    }
    const changed = await showImports(ctx, items, label, notes);
    if (changed.has("hook")) hooks.refresh(ctx);
    if (changed.has("agent")) agents?.refresh(ctx);
    if (changed.has("skill") || changed.has("command"))
      try {
        await ctx.reload();
      } catch {
        ctx.ui.notify("Run /reload to load the skill and command changes.", "info");
      }
  };

  pi.registerCommand("rosetta", {
    description:
      "Choose what Rosetta loads from other agent harnesses; /rosetta status shows what loaded and why; /rosetta trust or untrust decides project trust",
    getArgumentCompletions: (prefix: string) =>
      ["status", "trust", "untrust"]
        .filter((item) => item.startsWith(prefix))
        .map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase();
      if (action === "") {
        await imports(ctx);
        return;
      }
      if (action === "status") {
        await panel(ctx);
        return;
      }
      if (action === "trust" || action === "untrust") {
        try {
          saveTrust(ctx.cwd, action === "trust");
        } catch (error) {
          ctx.ui.notify(`The trust decision could not be saved: ${errorMessage(error)}`, "error");
          return;
        }
        const decision = readTrust(ctx.cwd);
        hooks.refresh(ctx);
        agents?.refresh(ctx);
        if (
          decision.source === "pi" &&
          decision.state !== (action === "trust" ? "trusted" : "untrusted")
        )
          ctx.ui.notify(
            "Saved, but Pi's own saved trust decision for this folder takes precedence.",
            "warning",
          );
        else
          ctx.ui.notify(
            action === "trust"
              ? "Project trusted: project hooks and agents load now; run /reload to load project skills and commands."
              : "Project not trusted: project hooks, skills, commands, and agents stay off.",
            "info",
          );
        return;
      }
      ctx.ui.notify(
        `Unknown /rosetta argument "${args.trim()}". Use /rosetta, /rosetta status, /rosetta trust or /rosetta untrust.`,
        "warning",
      );
    },
  });

  return {
    withheld(ctx) {
      const native = piCommandFiles(pi);
      const found = discoverResources(harnesses, ctx.cwd, false, native.skills, native.prompts);
      return [
        ...found.withheldRoots.map((root) => `${root.harness} skills: ${displayPath(root.path)}`),
        ...found.withheldCommands.map(
          (command) => `${command.harness} command /${command.name}: ${displayPath(command.path)}`,
        ),
      ];
    },
  };
}
