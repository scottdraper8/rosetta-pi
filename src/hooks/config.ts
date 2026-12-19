import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  asNumber,
  asRecord,
  asString,
  codexHome,
  geminiHome,
  grokHome,
  isDirectory,
  isFile,
  projectDirs,
  readJson,
  readText,
} from "../shared.js";

export type HookFormat = "claude" | "codex" | "grok" | "antigravity";

export type HookEvent =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "Stop"
  | "StopFailure"
  | "Interrupt"
  | "PreCompact"
  | "PostCompact"
  | "SessionEnd"
  | "PreModel"
  | "PostModel";

export interface HookHandler {
  format: HookFormat;
  source: string;
  scope: "global" | "project";
  name: string;
  nativeEvent: string;
  event: HookEvent | undefined;
  matcher: string | undefined;
  type: string;
  command: string | undefined;
  args: string[] | undefined;
  timeout: number | undefined;
  async: boolean;
  env: Record<string, string>;
  condition: string | undefined;
  baseDir: string;
}

export const FORMAT_LABELS: Record<HookFormat, string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok Build",
  antigravity: "Antigravity",
};

const EVENTS: Record<HookFormat, Record<string, HookEvent>> = {
  claude: {
    SessionStart: "SessionStart",
    UserPromptSubmit: "UserPromptSubmit",
    PreToolUse: "PreToolUse",
    PostToolUse: "PostToolUse",
    PostToolUseFailure: "PostToolUseFailure",
    Stop: "Stop",
    StopFailure: "StopFailure",
    Interrupt: "Interrupt",
    PreCompact: "PreCompact",
    PostCompact: "PostCompact",
    SessionEnd: "SessionEnd",
  },
  codex: {
    SessionStart: "SessionStart",
    UserPromptSubmit: "UserPromptSubmit",
    PreToolUse: "PreToolUse",
    PostToolUse: "PostToolUse",
    Stop: "Stop",
    Interrupt: "Interrupt",
    PreCompact: "PreCompact",
    PostCompact: "PostCompact",
    SessionEnd: "SessionEnd",
    PreModelRequest: "PreModel",
    PostModelRequest: "PostModel",
  },
  grok: {
    SessionStart: "SessionStart",
    UserPromptSubmit: "UserPromptSubmit",
    PreToolUse: "PreToolUse",
    PostToolUse: "PostToolUse",
    PostToolUseFailure: "PostToolUseFailure",
    Stop: "Stop",
    StopFailure: "StopFailure",
    StopCancelled: "Interrupt",
    PreCompact: "PreCompact",
    PostCompact: "PostCompact",
    SessionEnd: "SessionEnd",
  },
  antigravity: {
    SessionStart: "SessionStart",
    PreToolUse: "PreToolUse",
    PostToolUse: "PostToolUse",
    Stop: "Stop",
    PreInvocation: "PreModel",
    PostInvocation: "PostModel",
  },
};

interface FileSpec {
  format: HookFormat;
  path: string;
  scope: HookHandler["scope"];
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length === value.length ? items : undefined;
}

function stringMap(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function handlerFrom(
  spec: FileSpec,
  name: string,
  nativeEvent: string,
  matcher: string | undefined,
  raw: unknown,
): HookHandler | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const windows = process.platform === "win32";
  const command =
    (windows ? (asString(record.commandWindows) ?? asString(record.command_windows)) : undefined) ??
    asString(record.command);
  return {
    format: spec.format,
    source: spec.path,
    scope: spec.scope,
    name,
    nativeEvent,
    event: EVENTS[spec.format][nativeEvent],
    matcher,
    type: asString(record.type) ?? "command",
    command,
    args: stringList(record.args),
    timeout: asNumber(record.timeout),
    async: record.async === true,
    env: spec.format === "grok" ? stringMap(record.env) : {},
    condition: asString(record.if),
    baseDir: join(spec.path, ".."),
  };
}

function groupHandlers(
  spec: FileSpec,
  name: string,
  nativeEvent: string,
  entries: unknown,
): HookHandler[] {
  if (!Array.isArray(entries)) return [];
  const handlers: HookHandler[] = [];
  for (const entry of entries) {
    const record = asRecord(entry);
    if (!record) continue;
    if (Array.isArray(record.hooks)) {
      const matcher = asString(record.matcher);
      for (const raw of record.hooks) {
        const handler = handlerFrom(spec, name, nativeEvent, matcher, raw);
        if (handler) handlers.push(handler);
      }
    } else {
      const handler = handlerFrom(spec, name, nativeEvent, undefined, record);
      if (handler) handlers.push(handler);
    }
  }
  return handlers;
}

function parseHooksObject(spec: FileSpec, hooks: unknown, name: string): HookHandler[] {
  const record = asRecord(hooks);
  if (!record) return [];
  return Object.entries(record).flatMap(([event, entries]) =>
    groupHandlers(spec, name, event, entries),
  );
}

function parseFile(spec: FileSpec): HookHandler[] {
  const parsed = asRecord(readJson(spec.path));
  if (!parsed) return [];
  if (spec.format === "antigravity") {
    return Object.entries(parsed).flatMap(([name, group]) => {
      const record = asRecord(group);
      if (!record || record.enabled === false) return [];
      const { enabled: _enabled, ...events } = record;
      return parseHooksObject(spec, events, name);
    });
  }
  return parseHooksObject(spec, parsed.hooks, spec.path.split(/[\\/]/).pop() ?? spec.path);
}

function jsonFiles(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => join(dir, name))
      .filter(isFile);
  } catch {
    return [];
  }
}

function claudeDisabled(files: string[]): boolean {
  let disabled = false;
  for (const file of files) {
    const value = asRecord(readJson(file))?.disableAllHooks;
    if (typeof value === "boolean") disabled = value;
  }
  return disabled;
}

function codexDisabled(): boolean {
  const text = readText(join(codexHome(), "config.toml"));
  if (!text) return false;
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header?.[1]) {
      section = header[1].trim();
      continue;
    }
    if (section === "features" && /^\s*(?:hooks|codex_hooks)\s*=\s*false\b/.test(line)) return true;
  }
  return false;
}

export function hookFiles(cwd: string, includeProject: boolean): FileSpec[] {
  const dirs = includeProject ? projectDirs(cwd) : [];
  const specs: FileSpec[] = [];
  const add = (format: HookFormat, scope: FileSpec["scope"], paths: string[]) => {
    for (const path of paths) if (isFile(path)) specs.push({ format, path, scope });
  };

  const claudeGlobal = [join(homedir(), ".claude", "settings.json")];
  const claudeProject = dirs.flatMap((dir) => [
    join(dir, ".claude", "settings.json"),
    join(dir, ".claude", "settings.local.json"),
  ]);
  if (!claudeDisabled([...claudeGlobal, ...claudeProject].filter(isFile))) {
    add("claude", "global", claudeGlobal);
    add("claude", "project", claudeProject);
  }

  if (!codexDisabled()) {
    add("codex", "global", ["/etc/codex/hooks.json", join(codexHome(), "hooks.json")]);
    add(
      "codex",
      "project",
      dirs.map((dir) => join(dir, ".codex", "hooks.json")),
    );
  }

  add("grok", "global", jsonFiles(join(grokHome(), "hooks")));
  add(
    "grok",
    "project",
    dirs.flatMap((dir) => jsonFiles(join(dir, ".grok", "hooks"))),
  );

  add("antigravity", "global", [join(geminiHome(), "config", "hooks.json")]);
  add(
    "antigravity",
    "project",
    dirs.map((dir) => join(dir, ".agents", "hooks.json")),
  );
  return specs;
}

export function discoverHooks(cwd: string, includeProject: boolean): HookHandler[] {
  return hookFiles(cwd, includeProject).flatMap(parseFile);
}
