import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { stringify as tomlStringify } from "smol-toml";
import {
  captureAll,
  field,
  type HookRecord,
  type Json,
  jsonLines,
  linkTree,
  need,
  normalizer,
  type Recorded,
  type Reply,
  readRecords,
  recorder,
  root,
  run,
  which,
  writeTree,
} from "./common.ts";

type TrustLevel = "trusted" | "untrusted" | "unset";
type HookTrust = "own" | "none" | { as: string };
interface Handler {
  mark?: string;
  /** Names the handler for another's `trust.as`; defaults to the mark. */
  id?: string;
  trust?: HookTrust;
  enabled?: false;
  extra?: Record<string, Json>;
  /** A literal command, kept verbatim so its listed hash can be recomputed from the capture. */
  command?: string;
}
interface Group {
  matcher?: string;
  handlers?: Handler[];
}
type Events = Record<string, Group[]>;
interface Scenario {
  name: string;
  files?: Record<string, string>;
  codexHome?: Record<string, string>;
  /** The CODEX_HOME folder's name inside the capture folder; defaults to codex-home. */
  codexHomeName?: string;
  home?: Record<string, string>;
  outside?: Record<string, string>;
  links?: Record<string, string>;
  config?: string;
  /** Appended to CODEX_HOME/config.toml once the hooks are listed and trusted. */
  lateConfig?: string;
  /** Hook definitions by file: `home/<file>` under CODEX_HOME or `project/<file>` in the project. */
  hooks?: Record<string, Events>;
  replies?: Record<string, Reply[]>;
  projectTrust?: TrustLevel;
  prompt?: string;
  cwd?: string;
  promptInput?: string[];
  expect: (capture: Capture) => string | undefined;
}
interface Listed {
  key: string;
  eventName: string;
  sourcePath: string;
  currentHash: string;
  trustStatus: string;
  isManaged: boolean;
  [name: string]: Json;
}
interface HookList {
  hooks: Listed[];
  warnings: string[];
  errors: Json[];
}
interface Capture {
  hookList?: {
    before: HookList;
    writes: Record<string, Json>;
    after: HookList;
    afterLateConfig?: HookList;
  };
  hooks: HookRecord[];
  events: Json[];
  transcript: Json[];
  stderr: string[];
  promptInput?: Record<string, Json>;
}
interface Context {
  base: string;
  project: string;
  home: string;
  codexHome: string;
  records: string;
  cwd: string;
}

const codex = which(process.env.CODEX_BIN ?? "codex");
const mcpServer = join(root, "scripts", "capture", "mcp-server.mjs");
const mcpConfig = `[mcp_servers.capture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(mcpServer)}]\n`;
const authSource = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
const model = process.env.CAPTURE_MODEL ?? "gpt-6-luna";
const effort = process.env.CAPTURE_EFFORT ?? "low";

const ALL_EVENTS = [
  "PreModelRequest",
  "PostModelRequest",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "Interrupt",
];
const one = (matcher?: string): Group[] => [matcher === undefined ? {} : { matcher }];
const all = (): Events => Object.fromEntries(ALL_EVENTS.map((event) => [event, one()]));
const shellPrompt = "Run the shell command `cat notes.txt` once and reply with its output only.";
const okPrompt = "Reply with the single word OK.";
const events = (c: Capture, event: string) =>
  c.hooks.filter((h) => field(h.payload, "hook_event_name") === event);
const toolUses = (c: Capture, event: string, tool: string) =>
  events(c, event).filter((h) => field(h.payload, "tool_name") === tool);
const marked = (c: Capture, mark: string) => c.hooks.filter((h) => h.mark === mark);
const listed = (c: Capture) => need(c.hookList !== undefined, "a hook listing");
const prompted = (c: Capture) => need(c.promptInput !== undefined, "prompt input");

const md = (front: Record<string, string>, body: string) =>
  `---\n${Object.entries(front)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n---\n${body}\n`;
const skill = (name: string, description = `Skill ${name}.`) => md({ name, description }, name);

const scenarios: Scenario[] = [
  {
    name: "lifecycle",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": all() },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "PreToolUse", "Bash").length === 1, "one Bash call"),
  },
  {
    name: "apply-patch",
    hooks: {
      "home/hooks.json": {
        PreToolUse: [
          { matcher: "apply_patch", handlers: [{ mark: "apply_patch" }] },
          { matcher: "Write", handlers: [{ mark: "Write" }] },
          { matcher: "Edit", handlers: [{ mark: "Edit" }] },
          { matcher: "Bash", handlers: [{ mark: "Bash" }] },
        ],
        PostToolUse: one(),
      },
    },
    prompt:
      "Use the apply_patch tool, not the shell: first create the file out.txt containing exactly the line one, then change one to two in out.txt. Then reply DONE.",
    expect: (c) =>
      need(toolUses(c, "PostToolUse", "apply_patch").length >= 2, "two apply_patch calls"),
  },
  {
    name: "pre-tool-deny",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": { PreToolUse: one("Bash"), PostToolUse: one(), Stop: one() } },
    replies: {
      PreToolUse: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "DENIED-BY-CAPTURE-HOOK",
            },
          },
        },
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PreToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-exit-2",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": { PreToolUse: one("Bash"), PostToolUse: one() } },
    replies: { PreToolUse: [{ exit: 2, stderr: "BLOCKED-BY-EXIT-2" }] },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PreToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-exit-2-empty",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": { PreToolUse: one("Bash"), PostToolUse: one() } },
    replies: { PreToolUse: [{ exit: 2 }] },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PreToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-updated-input",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": { PreToolUse: one("Bash"), PostToolUse: one() } },
    replies: {
      PreToolUse: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "allow",
              updatedInput: { command: "echo REWRITTEN-BY-CAPTURE-HOOK" },
            },
          },
        },
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "the rewritten call ran"),
  },
  {
    name: "post-tool-block",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": { PostToolUse: one("Bash"), Stop: one() } },
    replies: { PostToolUse: [{ stdout: { decision: "block", reason: "BLOCKED-AFTER-TOOL" } }] },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "post-tool-context",
    files: { "notes.txt": "hello\n" },
    hooks: { "home/hooks.json": { PostToolUse: one("Bash") } },
    replies: {
      PostToolUse: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "PostToolUse",
              additionalContext: "POST-TOOL-CONTEXT-TOKEN",
            },
          },
        },
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "prompt-block",
    hooks: { "home/hooks.json": { UserPromptSubmit: one(), Stop: one(), SessionEnd: one() } },
    replies: { UserPromptSubmit: [{ stdout: { decision: "block", reason: "BLOCKED-PROMPT" } }] },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "UserPromptSubmit").length === 1, "the prompt hook ran"),
  },
  {
    name: "prompt-context",
    hooks: { "home/hooks.json": { UserPromptSubmit: one() } },
    replies: {
      UserPromptSubmit: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "UserPromptSubmit",
              additionalContext: "Also reply with the single word CONTEXT.",
            },
          },
        },
      ],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "UserPromptSubmit").length === 1, "the prompt hook ran"),
  },
  {
    name: "stop-block",
    hooks: { "home/hooks.json": { Stop: one(), SessionStart: one() } },
    replies: {
      Stop: [
        {
          stdout: {
            decision: "block",
            reason: `Reply with the single word AGAIN & nothing <else> "quoted" 'here'.`,
          },
        },
        {},
      ],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "Stop").length >= 2, "the stop hook continued the run"),
  },
  {
    name: "stop-exit-2",
    hooks: { "home/hooks.json": { Stop: one() } },
    replies: { Stop: [{ exit: 2, stderr: "Reply with the single word EXITTWO." }, {}] },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "Stop").length >= 2, "the stop hook continued the run"),
  },
  {
    name: "stop-block-quoted-source",
    codexHomeName: 'codex"home',
    hooks: { "home/hooks.json": { Stop: one() } },
    replies: {
      Stop: [{ stdout: { decision: "block", reason: "Reply with the single word AGAIN." } }, {}],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "Stop").length >= 2, "the stop hook continued the run"),
  },
  {
    name: "pre-tool-deny-mcp",
    config: mcpConfig,
    hooks: { "home/hooks.json": { PreToolUse: one(), PostToolUse: one() } },
    replies: {
      PreToolUse: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "DENIED-BY-CAPTURE-HOOK.",
            },
          },
        },
      ],
    },
    prompt:
      "Call the echo tool of the capture MCP server once with the text hello, without using the shell, and reply with what it returned.",
    expect: (c) =>
      need(
        events(c, "PreToolUse").some((h) =>
          String(field(h.payload, "tool_name")).startsWith("mcp__"),
        ),
        "an MCP tool call",
      ),
  },
  {
    name: "session-start-context",
    hooks: { "home/hooks.json": { SessionStart: one() } },
    replies: {
      SessionStart: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "SessionStart",
              additionalContext: "SESSION-CONTEXT-TOKEN",
            },
          },
        },
      ],
    },
    prompt: okPrompt,
    expect: (c) => need(events(c, "SessionStart").length === 1, "the session hook ran"),
  },
  {
    name: "hook-cwd",
    files: { "notes.txt": "hello\n", "pkg/inner/keep.txt": "x\n" },
    hooks: { "home/hooks.json": { SessionStart: one(), PreToolUse: one(), Stop: one() } },
    cwd: "pkg/inner",
    prompt: "Run the shell command `pwd` once and reply with its output only.",
    expect: (c) => need(events(c, "PreToolUse").length >= 1, "a tool call"),
  },
  {
    name: "hooks-both-files",
    hooks: {
      "home/hooks.json": { SessionStart: [{ handlers: [{ mark: "json" }] }] },
      "home/config.toml": { SessionStart: [{ handlers: [{ mark: "toml" }] }] },
    },
    prompt: okPrompt,
    expect: (c) => listed(c) ?? need(c.hooks.length >= 1, "a hook ran"),
  },
  ...(
    [
      ["features-off", "[features]\nhooks = false\n"],
      ["features-legacy-off", "[features]\ncodex_hooks = false\n"],
      ["features-alias", "[features]\ncodex_hooks = false\nhooks = true\n"],
    ] as const
  ).map(
    ([name, lateConfig]): Scenario => ({
      name,
      lateConfig,
      hooks: { "home/hooks.json": { SessionStart: one(), UserPromptSubmit: one(), Stop: one() } },
      prompt: okPrompt,
      expect: (c) =>
        need(
          c.hookList?.after.hooks.filter((h) => h.trustStatus === "trusted").length === 3,
          "precondition: three trusted hooks before the switch",
        ) ??
        need(
          c.events.some((e) => field(e, "type") === "turn.completed"),
          "a completed turn",
        ),
    }),
  ),
];

const projectLayers = (projectTrust: TrustLevel): Scenario => ({
  name: `project-${projectTrust}`,
  projectTrust,
  files: { "pkg/keep.txt": "x\n" },
  cwd: "pkg",
  hooks: {
    "home/hooks.json": { SessionStart: [{ handlers: [{ mark: "user" }] }] },
    "project/.codex/hooks.json": { SessionStart: [{ handlers: [{ mark: "root-json" }] }] },
    "project/pkg/.codex/config.toml": { SessionStart: [{ handlers: [{ mark: "pkg-toml" }] }] },
  },
  prompt: okPrompt,
  expect: (c) => need(marked(c, "user").length === 1, "control: the user hook ran"),
});
scenarios.push(projectLayers("trusted"), projectLayers("untrusted"), projectLayers("unset"));

const pair = (
  label: string,
  declared: Record<string, Json>,
  sibling: Record<string, Json> = {},
): Group[] => [
  { handlers: [{ mark: label, trust: { as: `${label}/sibling` }, extra: declared }] },
  { handlers: [{ mark: label, id: `${label}/sibling`, trust: "none", extra: sibling }] },
];
scenarios.push({
  name: "hook-trust",
  files: { "notes.txt": "hello\n" },
  hooks: {
    "home/hooks.json": {
      PreToolUse: [
        { matcher: "Bash", handlers: [{ mark: "exact" }] },
        ...pair("timeout-600", { timeout: 600 }),
        ...pair("roots-false", { includeWorkspaceRoots: false }),
        ...pair("roots-true", { includeWorkspaceRoots: true }),
        ...pair("block", { onFailure: "block" }),
        ...pair("limit-default", { additionalContextLimit: 2500 }),
        ...pair("limit-custom", { additionalContextLimit: 20000 }),
        ...pair("status", { statusMessage: "Checking" }),
        ...pair("async", { async: true }),
        { matcher: "Bash", handlers: [{ mark: "matcher", trust: { as: "matcher/sibling" } }] },
        {
          matcher: "Read",
          handlers: [{ mark: "matcher", id: "matcher/sibling", trust: "none" }],
        },
        { handlers: [{ mark: "none", trust: "none" }] },
        { handlers: [{ mark: "disabled", enabled: false }] },
      ],
      Stop: [
        ...pair("stop-limit", { additionalContextLimit: 4096 }),
        { handlers: [{ mark: "stop-limit-own", extra: { additionalContextLimit: 4096 } }] },
      ],
      SessionEnd: pair("clamp", { timeout: 10 }, { timeout: 3 }),
    },
    "home/config.toml": { UserPromptSubmit: [{ handlers: [{ mark: "toml" }] }] },
  },
  prompt: shellPrompt,
  expect: (c) => listed(c) ?? need(marked(c, "exact").length === 1, "control: the exact hook ran"),
});

const literal = (command: string, extra: Record<string, Json> = {}): Group => ({
  handlers: [{ mark: command, command, extra }],
});
scenarios.push({
  name: "trust-hashes",
  projectTrust: "trusted",
  hooks: {
    "home/hooks.json": {
      ...Object.fromEntries(ALL_EVENTS.map((event) => [event, [literal(`true ${event}`)]])),
      PreToolUse: [
        { matcher: "^(Bash|apply_patch)$", ...literal("true regex") },
        { matcher: "*", ...literal("true star") },
        literal("true timeout", { timeout: 30 }),
        literal("true status", { statusMessage: "Checking the call" }),
        literal("true async", { async: true }),
        literal("true block", { onFailure: "block" }),
        literal("true roots", { includeWorkspaceRoots: true }),
        literal("true limit", { additionalContextLimit: 1000 }),
        literal(`printf '%s' "h\u00e9llo "w\u00f6rld"" > /dev/null`),
        literal("true all", {
          timeout: 45,
          statusMessage: "All fields",
          onFailure: "block",
          includeWorkspaceRoots: true,
          additionalContextLimit: 3000,
        }),
      ],
      SessionEnd: [literal("true clamp", { timeout: 10 })],
      Stop: [literal("true stop-limit", { additionalContextLimit: 4096 })],
    },
    "home/config.toml": {
      UserPromptSubmit: [literal("true toml", { timeout: 20, statusMessage: "From TOML" })],
      PostToolUse: [{ matcher: "Edit|Write", ...literal("true toml-matcher") }],
    },
    "project/.codex/hooks.json": {
      SessionStart: [{ matcher: "startup", ...literal("true project") }],
    },
  },
  expect: (c) =>
    listed(c) ??
    need(
      c.hookList?.after.hooks.length === 26 &&
        c.hookList.after.hooks.every((hook) => hook.trustStatus === "trusted"),
      "every literal hook is listed and trusted",
    ),
});

const agentsLayout = {
  "AGENTS.md": "root agents\n",
  "AGENTS.override.md": "root override\n",
  "pkg/AGENTS.md": "pkg agents\n",
  "pkg/sub/AGENTS.override.md": "",
  "pkg/sub/AGENTS.md": "sub agents\n",
};
const agentsHome = { "AGENTS.override.md": "  \n", "AGENTS.md": "home agents\n" };
for (const projectTrust of ["trusted", "untrusted", "unset"] as const)
  scenarios.push({
    name: `agents-md-${projectTrust}`,
    projectTrust,
    files: agentsLayout,
    codexHome: agentsHome,
    cwd: "pkg/sub",
    promptInput: ["pkg/sub", ""],
    expect: prompted,
  });

const skillsLayout = {
  ".codex/skills/cs/SKILL.md": skill("cs"),
  ".codex/skills/dup/SKILL.md": skill("dup", "Root codex dup."),
  ".codex/skills/a/b/c/d/e/deep6/SKILL.md": skill("deep6"),
  ".codex/skills/a/b/c/d/e/f/deep7/SKILL.md": skill("deep7"),
  ".codex/skills/.hidden/SKILL.md": skill("hidden"),
  ".codex/skills/outer/SKILL.md": skill("outer"),
  ".codex/skills/outer/inner/SKILL.md": skill("inner"),
  "pkg/.codex/skills/pcs/SKILL.md": skill("pcs"),
  "pkg/.codex/skills/dup/SKILL.md": skill("dup", "Pkg codex dup."),
  ".agents/skills/as/SKILL.md": skill("as"),
  "pkg/.agents/skills/pas/SKILL.md": skill("pas"),
  "pkg/sub/keep.txt": "x\n",
};
const skillsHome = {
  "skills/us/SKILL.md": skill("us"),
  "skills/.system/sys/SKILL.md": skill("sys"),
  "skills/.system/sysgroup/deep/SKILL.md": skill("sysdeep"),
};
for (const projectTrust of ["trusted", "untrusted"] as const)
  scenarios.push({
    name: `skills-${projectTrust}`,
    projectTrust,
    files: skillsLayout,
    codexHome: skillsHome,
    home: { ".agents/skills/hs/SKILL.md": skill("hs") },
    outside: { "linked-skill/SKILL.md": skill("linked") },
    links: { ".codex/skills/linked": "../../../linked-skill" },
    cwd: "pkg/sub",
    promptInput: ["pkg/sub"],
    expect: prompted,
  });
scenarios.push({
  name: "skills-bundled-off",
  config: "[skills.bundled]\nenabled = false\n",
  codexHome: skillsHome,
  promptInput: [""],
  expect: prompted,
});

scenarios.push({
  name: "skills-system-kept",
  codexHome: {
    "skills/.system/.codex-system-skills.marker": "1c4a52356a7ca1c0\n",
    "skills/.system/handmade/SKILL.md": skill("handmade"),
    "skills/us/SKILL.md": skill("us"),
  },
  promptInput: [""],
  expect: prompted,
});

const role = (name: string, description: string, extra = "") =>
  `name = "${name}"\ndescription = "${description}"\ndeveloper_instructions = "Act as ${name}."\n${extra}`;
const rolesHome = {
  "agents/rev.toml": role("rev", "Reviews code."),
  "agents/nested/deep.toml": role("deep", "Nested role file."),
  "agents/noinstr.toml": 'name = "noinstr"\ndescription = "No instructions."\n',
  "agents/tabled.toml": 'developer_instructions = "Act as tabled."\n',
  "agents/notes.md": "not a role\n",
};
const rolesConfig =
  '[agents.tabled]\ndescription = "Declared in config.toml."\nconfig_file = "agents/tabled.toml"\n';
for (const projectTrust of ["trusted", "untrusted"] as const)
  scenarios.push({
    name: `agent-roles-${projectTrust}`,
    projectTrust,
    codexHome: rolesHome,
    config: rolesConfig,
    files: {
      ".codex/agents/proj.toml": role("proj", "Project role."),
      ".codex/agents/rev.toml": role("rev", "Project reviewer."),
    },
    promptInput: [""],
    expect: prompted,
  });
scenarios.push({
  name: "agent-roles-none",
  promptInput: [""],
  expect: prompted,
});

const DEVELOPER_OMIT = [
  "You are Codex",
  "<permissions instructions>",
  "<tools>",
  "<apps_instructions>",
  "<plugins_instructions>",
];

function compactText(text: string): string {
  const omitted = DEVELOPER_OMIT.find((prefix) => text.startsWith(prefix));
  if (omitted) return `${omitted} <omitted>`;
  return text
    .replace(/<current_date>[^<]*<\/current_date>/g, "<current_date><date></current_date>")
    .replace(/<timezone>[^<]*<\/timezone>/g, "<timezone><timezone></timezone>");
}

const texts = (content: Json | undefined): Json =>
  Array.isArray(content)
    ? content.map((part) => {
        const text = field(part, "text");
        return typeof text === "string" ? compactText(text) : { type: field(part, "type") ?? null };
      })
    : typeof content === "string"
      ? compactText(content)
      : null;

function compactItem(item: Json): Json | undefined {
  const type = field(item, "type");
  switch (type) {
    case "message":
      return { type, role: field(item, "role") ?? null, content: texts(field(item, "content")) };
    case "custom_tool_call":
      return { type, name: field(item, "name") ?? null, input: field(item, "input") ?? null };
    case "function_call":
      return {
        type,
        name: field(item, "name") ?? null,
        arguments: field(item, "arguments") ?? null,
      };
    case "custom_tool_call_output":
    case "function_call_output":
      return { type, output: texts(field(item, "output")) };
    case "additional_tools":
    case "reasoning":
      return undefined;
    default:
      return { type: type ?? null };
  }
}

function agentTypeDescription(value: Json | undefined): Json | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = agentTypeDescription(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (value === null || typeof value !== "object") return undefined;
  if (value.name === "spawn_agent") {
    const properties = field(field(value, "parameters"), "properties");
    return field(field(properties, "agent_type"), "description") ?? null;
  }
  return agentTypeDescription(Object.values(value));
}

function rollouts(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? rollouts(join(dir, entry.name))
      : entry.name.endsWith(".jsonl")
        ? [join(dir, entry.name)]
        : [],
  );
}

function transcript(codexHome: string): Json[] {
  return rollouts(join(codexHome, "sessions"))
    .sort()
    .flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          const entry = JSON.parse(line) as Json;
          if (field(entry, "type") !== "response_item") return [];
          const item = compactItem(field(entry, "payload") ?? null);
          return item === undefined ? [] : [item];
        }),
    );
}

function quoteArg(value: string): string {
  if (!/^[A-Za-z0-9_./:@%+=-]+$/.test(value)) throw new Error(`unsafe hook argument: ${value}`);
  return value;
}

function hookCommand(mark: string | undefined): string {
  return [process.execPath, recorder, ...(mark === undefined ? [] : [mark])]
    .map(quoteArg)
    .join(" ");
}

function hookTable(events: Events): Record<string, Json> {
  return Object.fromEntries(
    Object.entries(events).map(([event, groups]) => [
      event,
      groups.map((group) => ({
        ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
        hooks: (group.handlers ?? [{}]).map((handler) => ({
          type: "command",
          command: handler.command ?? hookCommand(handler.mark),
          ...(handler.extra ?? {}),
        })),
      })),
    ]),
  );
}

function locate(location: string, context: Context): string {
  const slash = location.indexOf("/");
  const where = location.slice(0, slash);
  const file = location.slice(slash + 1);
  if (where === "home") return join(context.codexHome, file);
  if (where === "project") return join(context.project, file);
  throw new Error(`unknown hook location ${location}`);
}

function writeHooks(scenario: Scenario, context: Context) {
  for (const [location, events] of Object.entries(scenario.hooks ?? {})) {
    const path = locate(location, context);
    const table = hookTable(events);
    mkdirSync(dirname(path), { recursive: true });
    if (path.endsWith(".json"))
      writeFileSync(path, `${JSON.stringify({ hooks: table }, null, 2)}\n`);
    else {
      const before = existsSync(path) ? readFileSync(path, "utf8") : "";
      writeFileSync(
        path,
        `${before}${before && !before.endsWith("\n") ? "\n" : ""}${tomlStringify({ hooks: table })}\n`,
      );
    }
  }
}

function homeConfig(scenario: Scenario, context: Context): string {
  const lines = [`model = "${model}"`, `model_reasoning_effort = "${effort}"`, ""];
  if (scenario.config) lines.push(scenario.config.trimEnd(), "");
  const level = scenario.projectTrust ?? "trusted";
  if (level !== "unset")
    lines.push(`[projects.${JSON.stringify(context.project)}]`, `trust_level = "${level}"`, "");
  return lines.join("\n");
}

interface Declared {
  location: string;
  path: string;
  event: string;
  group: number;
  handler: number;
  spec: Handler;
}

function declared(scenario: Scenario, context: Context): Declared[] {
  return Object.entries(scenario.hooks ?? {}).flatMap(([location, events]) =>
    Object.entries(events).flatMap(([event, groups]) =>
      groups.flatMap((group, groupIndex) =>
        (group.handlers ?? [{}]).map((spec, handlerIndex) => ({
          location,
          path: locate(location, context),
          event,
          group: groupIndex,
          handler: handlerIndex,
          spec,
        })),
      ),
    ),
  );
}

function listingOf(list: HookList, hook: Declared): Listed | undefined {
  return list.hooks.find(
    (entry) =>
      entry.sourcePath === hook.path &&
      entry.eventName.toLowerCase() === hook.event.toLowerCase() &&
      entry.key.endsWith(`:${hook.group}:${hook.handler}`),
  );
}

function trustWrites(scenario: Scenario, context: Context, list: HookList): Record<string, Json> {
  const hooks = declared(scenario, context);
  const byId = new Map(hooks.map((hook) => [hook.spec.id ?? hook.spec.mark, hook]));
  const writes: Record<string, Json> = {};
  for (const hook of hooks) {
    const entry = listingOf(list, hook);
    if (!entry || entry.isManaged) continue;
    const trust = hook.spec.trust ?? "own";
    const state: Record<string, Json> = {};
    if (trust === "own") state.trusted_hash = entry.currentHash;
    else if (trust !== "none") {
      const sibling = byId.get(trust.as);
      const siblingEntry = sibling && listingOf(list, sibling);
      if (!siblingEntry) throw new Error(`${scenario.name}: no listed sibling ${trust.as}`);
      state.trusted_hash = siblingEntry.currentHash;
    }
    if (hook.spec.enabled === false) state.enabled = false;
    if (Object.keys(state).length) writes[entry.key] = state;
  }
  return writes;
}

class AppServer {
  private buffer = "";
  private next = 0;
  private readonly waiting = new Map<number, (message: Record<string, Json>) => void>();
  private readonly child;

  constructor(cwd: string, env: NodeJS.ProcessEnv) {
    this.child = spawn(codex, ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let end = this.buffer.indexOf("\n"); end >= 0; end = this.buffer.indexOf("\n")) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        if (!line.trim()) continue;
        const message = JSON.parse(line) as Record<string, Json>;
        const id = message.id;
        if (typeof id === "number") this.waiting.get(id)?.(message);
      }
    });
  }

  call(method: string, params: Json): Promise<Json> {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 60_000);
      this.waiting.set(id, (message) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        if (message.error) reject(new Error(`${method}: ${JSON.stringify(message.error)}`));
        else resolve(message.result ?? null);
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async start() {
    await this.call("initialize", { clientInfo: { name: "rosetta-capture", version: "0" } });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
  }

  async hooks(cwd: string): Promise<HookList> {
    const result = await this.call("hooks/list", { cwds: [cwd] });
    const entry = (field(result, "data") as Json[])[0];
    return {
      hooks: (field(entry, "hooks") ?? []) as unknown as Listed[],
      warnings: (field(entry, "warnings") ?? []) as string[],
      errors: (field(entry, "errors") ?? []) as Json[],
    };
  }

  stop() {
    this.child.kill();
  }
}

async function listAndTrust(scenario: Scenario, context: Context, env: NodeJS.ProcessEnv) {
  const server = new AppServer(context.cwd, env);
  try {
    await server.start();
    const before = await server.hooks(context.cwd);
    for (const hook of before.hooks)
      if (!hook.sourcePath.startsWith(`${context.base}/`))
        throw new Error(`${scenario.name}: a hook outside the capture is listed: ${hook.key}`);
    const writes = trustWrites(scenario, context, before);
    if (Object.keys(writes).length)
      await server.call("config/batchWrite", {
        edits: [{ keyPath: "hooks.state", value: writes, mergeStrategy: "upsert" }],
        reloadUserConfig: true,
      });
    const after = await server.hooks(context.cwd);
    if (!scenario.lateConfig) return { before, writes, after };
    const config = join(context.codexHome, "config.toml");
    writeFileSync(config, `${readFileSync(config, "utf8").trimEnd()}\n\n${scenario.lateConfig}`);
    return { before, writes, after, afterLateConfig: await server.hooks(context.cwd) };
  } finally {
    server.stop();
  }
}

function copyAuth(codexHome: string): () => void {
  const original = readFileSync(authSource);
  const copy = join(codexHome, "auth.json");
  writeFileSync(copy, original, { mode: 0o600 });
  return () => {
    if (existsSync(copy)) {
      const after = readFileSync(copy);
      if (!after.equals(original) && readFileSync(authSource).equals(original)) {
        const staged = `${authSource}.rosetta-capture`;
        writeFileSync(staged, after, { mode: 0o600 });
        renameSync(staged, authSource);
      }
    }
    rmSync(copy, { force: true });
  };
}

async function capture(scenario: Scenario): Promise<Recorded<Capture>> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "rosetta-codex-capture-")));
  const context: Context = {
    base,
    project: join(base, "project"),
    home: join(base, "home"),
    codexHome: join(base, scenario.codexHomeName ?? "codex-home"),
    records: join(base, "records"),
    cwd: join(base, "project", scenario.cwd ?? ""),
  };
  const records = context.records;
  for (const dir of [context.project, context.home, context.codexHome, records, context.cwd])
    mkdirSync(dir, { recursive: true });
  writeTree(context.project, scenario.files ?? {}, base);
  writeTree(context.codexHome, scenario.codexHome ?? {}, base);
  writeTree(context.home, scenario.home ?? {}, base);
  writeTree(base, scenario.outside ?? {}, base);
  linkTree(context.project, scenario.links ?? {});
  const config = homeConfig(scenario, context);
  writeFileSync(join(context.codexHome, "config.toml"), config);
  writeHooks(scenario, context);
  writeFileSync(join(records, "replies.json"), JSON.stringify(scenario.replies ?? {}));
  const env: NodeJS.ProcessEnv = {
    PATH: [dirname(process.execPath), dirname(codex), "/usr/bin", "/bin"].join(":"),
    HOME: context.home,
    CODEX_HOME: context.codexHome,
    USER: process.env.USER,
    SHELL: "/bin/sh",
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    TMPDIR: tmpdir(),
    CAPTURE_DIR: records,
    CAPTURE_ENV: "all",
  };
  run("git", ["init", "-q"], context.project, env);
  const release = copyAuth(context.codexHome);
  let raw: Capture;
  try {
    const hookList = scenario.hooks ? await listAndTrust(scenario, context, env) : undefined;
    const promptInput = scenario.promptInput
      ? Object.fromEntries(
          scenario.promptInput.map((dir) => {
            const out = run(codex, ["debug", "prompt-input"], join(context.project, dir), env, "");
            if (out.status !== 0) throw new Error(`prompt-input failed: ${out.stderr}`);
            const items = JSON.parse(out.stdout) as Json[];
            return [
              dir,
              {
                messages: items.flatMap((item) => {
                  const compact = compactItem(item);
                  return compact === undefined ? [] : [compact];
                }),
                agentTypes: agentTypeDescription(items) ?? null,
              },
            ];
          }),
        )
      : undefined;
    let out: { stdout: string; stderr: string } = { stdout: "", stderr: "" };
    if (scenario.prompt !== undefined)
      out = run(
        codex,
        ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", scenario.prompt],
        context.cwd,
        env,
        "",
      );
    raw = {
      ...(hookList ? { hookList } : {}),
      hooks: readRecords(records),
      events: jsonLines(out.stdout),
      transcript: transcript(context.codexHome),
      stderr: out.stderr.split("\n").filter((line) => line.trim()),
      ...(promptInput ? { promptInput } : {}),
    };
  } finally {
    release();
  }
  const walk = normalize(context);
  const tables = Object.fromEntries(
    Object.entries(scenario.hooks ?? {}).map(([location, events]) => [location, hookTable(events)]),
  );
  return {
    raw,
    base,
    walk,
    document: () => ({
      scenario: scenario.name,
      codex: version,
      model,
      cwd: walk(context.cwd),
      prompt: scenario.prompt ?? null,
      projectTrust: scenario.projectTrust ?? "trusted",
      files: scenario.files ?? {},
      ...(scenario.codexHome ? { codexHome: scenario.codexHome } : {}),
      ...(scenario.codexHomeName ? { codexHomeName: scenario.codexHomeName } : {}),
      ...(scenario.home ? { home: scenario.home } : {}),
      ...(scenario.outside ? { outside: scenario.outside } : {}),
      ...(scenario.links ? { links: scenario.links } : {}),
      config: walk(config),
      ...(scenario.lateConfig ? { lateConfig: scenario.lateConfig } : {}),
      hookFiles: walk(tables as Json),
      ...(raw.hookList ? { hookList: walk(raw.hookList as unknown as Json) } : {}),
      hooks: raw.hooks.map((h) => walk(h as unknown as Json)),
      events: raw.events.map((e) => walk(e)),
      transcript: raw.transcript.map((t) => walk(t)),
      stderr: raw.stderr.map((line) => walk(line)),
      ...(raw.promptInput ? { promptInput: walk(raw.promptInput as Json) } : {}),
    }),
  };
}

const VOLATILE_NUMBERS = new Set([
  "cached_input_tokens",
  "cache_write_input_tokens",
  "reasoning_output_tokens",
  "total_tokens",
]);

function normalize(context: Context) {
  return normalizer(
    [
      [recorder, "<recorder>"],
      [mcpServer, "<mcp-server>"],
      [process.execPath, "<node>"],
      [dirname(process.execPath), "<node-dir>"],
      [context.project, "<project>"],
      [context.codexHome, "<codex-home>"],
      [context.home, "<home>"],
      [context.base, "<capture>"],
      [realpathSync(tmpdir()), "<tmp>"],
      [tmpdir(), "<tmp>"],
      [userInfo().username, "<user>"],
    ],
    {
      volatile: VOLATILE_NUMBERS,
      patterns: [
        [/\bresp_[0-9a-f]+/g, "<response-id>"],
        [/\bcall_[A-Za-z0-9]+/g, "<call-id>"],
        [/codex-arg0[A-Za-z0-9]+/g, "codex-arg0<random>"],
        [
          /\d{4}\/\d{2}\/\d{2}\/rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/g,
          "<date>/rollout-<time>-",
        ],
        [/Wall time \d+(?:\.\d+)? seconds/g, "Wall time <seconds> seconds"],
      ],
    },
  );
}

function privateText(text: string): string | undefined {
  const email = run("git", ["config", "user.email"], process.cwd(), process.env).stdout.trim();
  for (const secret of [homedir(), hostname(), email].filter((value) => value.length > 3))
    if (text.includes(secret)) return `the capture holds private text (${secret.length} chars)`;
  return undefined;
}

function codexVersion(): string {
  const out = run(codex, ["--version"], process.cwd(), process.env).stdout.trim();
  const match = /^codex-cli (\d+\.\d+\.\d+)$/.exec(out);
  if (!match) throw new Error(`unexpected codex --version output: ${out}`);
  return match[1] as string;
}

const version = codexVersion();

await captureAll<Scenario, Capture>({
  system: "codex",
  artifact: "codex-capture",
  script: "scripts/capture/codex.ts",
  version,
  scenarios,
  capture,
  expect: (scenario, raw) => scenario.expect(raw),
  guard: privateText,
});
