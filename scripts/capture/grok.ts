import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  captureAll,
  field,
  type HookRecord,
  type Json,
  jsonLines,
  linkTree,
  need,
  normalizer,
  type Reply,
  readRecords,
  recorder,
  run,
  which,
  writeTree,
} from "./common.ts";

interface Group {
  matcher?: string;
}
interface Scenario {
  name: string;
  files?: Record<string, string>;
  hooks?: Record<string, Group[]>;
  hookFile?: string;
  replies?: Record<string, Reply[]>;
  prompt?: string;
  cwd?: string;
  inspect?: boolean;
  inspectFrom?: string[];
  git?: boolean;
  trust?: boolean;
  worktree?: string;
  links?: Record<string, string>;
  outside?: Record<string, string>;
  grokHome?: Record<string, string>;
  homeFiles?: Record<string, string>;
  expect: (capture: Capture) => string | undefined;
}
interface Capture {
  hooks: HookRecord[];
  messages: Json[];
  inspect?: Json;
  inspectFrom?: Record<string, Json>;
}

const grok = which(process.env.GROK_BIN ?? "grok");
const grokHome = process.env.GROK_HOME ?? join(homedir(), ".grok");

const ALL_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionDenied",
  "Stop",
  "StopFailure",
  "StopCancelled",
  "Notification",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "SessionEnd",
];
const all = (): Record<string, Group[]> => Object.fromEntries(ALL_EVENTS.map((e) => [e, [{}]]));
const shellPrompt = "Run the shell command `cat notes.txt` once and reply with its output only.";
const toolUses = (c: Capture, name: string) =>
  c.hooks.filter((h) => h.event === "pre_tool_use" && field(h.payload, "toolName") === name);
const events = (c: Capture, event: string) => c.hooks.filter((h) => h.event === event);

const scenarios: Scenario[] = [
  {
    name: "lifecycle",
    files: { "notes.txt": "hello\n" },
    hooks: all(),
    prompt: shellPrompt,
    expect: (c) =>
      need(toolUses(c, "run_terminal_command").length === 1, "one run_terminal_command call"),
  },
  {
    name: "file-tools",
    files: { "notes.txt": "hello\n", "src/a.txt": "alpha\n" },
    hooks: { PreToolUse: [{}], PostToolUse: [{}], PostToolUseFailure: [{}] },
    prompt:
      "Do these steps in order, using your file tools and not the shell: 1. read notes.txt; 2. create out.txt containing exactly the word one; 3. replace one with two in out.txt; 4. search the project for the text alpha; 5. list the files in the src directory. Then reply DONE.",
    expect: (c) => {
      const names = new Set(events(c, "pre_tool_use").map((h) => field(h.payload, "toolName")));
      return need(names.size >= 4, `at least four file tools (saw ${[...names].join(", ")})`);
    },
  },
  {
    name: "pre-tool-deny",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "run_terminal_command" }], PostToolUse: [{}], Stop: [{}] },
    replies: {
      pre_tool_use: [{ stdout: { decision: "deny", reason: "DENIED-BY-CAPTURE-HOOK" } }],
    },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "run_terminal_command").length >= 1, "a shell call"),
  },
  {
    name: "pre-tool-updated-input",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "run_terminal_command" }], PostToolUse: [{}] },
    replies: {
      pre_tool_use: [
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
    expect: (c) => need(events(c, "post_tool_use").length >= 1, "the rewritten call ran"),
  },
  {
    name: "pre-tool-continue-false",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{}], PostToolUse: [{}], Stop: [{}], StopCancelled: [{}] },
    replies: {
      pre_tool_use: [{ stdout: { continue: false, stopReason: "HALTED-BY-CAPTURE-HOOK" } }],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "pre_tool_use").length >= 1, "a tool call"),
  },
  {
    name: "pre-tool-exit-2",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "run_terminal_command" }], PostToolUse: [{}] },
    replies: { pre_tool_use: [{ exit: 2, stderr: "BLOCKED-BY-EXIT-2" }] },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "run_terminal_command").length >= 1, "a shell call"),
  },
  {
    name: "post-tool-replace",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "run_terminal_command" }] },
    replies: {
      post_tool_use: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "PostToolUse",
              updatedToolOutput: "REPLACED-BY-CAPTURE-HOOK",
            },
          },
        },
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "post_tool_use").length >= 1, "a shell call"),
  },
  {
    name: "stop-block",
    hooks: { Stop: [{}] },
    replies: {
      stop: [{ stdout: { decision: "block", reason: "Reply with the single word AGAIN." } }],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "stop").length >= 2, "the stop hook continued the run"),
  },
  {
    name: "stop-context",
    hooks: { Stop: [{}] },
    replies: {
      stop: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "Stop",
              additionalContext: "Also reply with the single word CONTEXT.",
            },
          },
        },
        {},
      ],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "stop").length >= 2, "the context continued the run"),
  },
  {
    name: "prompt-block",
    hooks: { UserPromptSubmit: [{}], Stop: [{}], StopCancelled: [{}], SessionEnd: [{}] },
    replies: {
      user_prompt_submit: [{ stdout: { decision: "block", reason: "BLOCKED-PROMPT" } }],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "user_prompt_submit").length === 1, "the prompt hook ran"),
  },
  {
    name: "hook-cwd",
    files: { "notes.txt": "hello\n", "pkg/inner/keep.txt": "x\n" },
    hooks: { SessionStart: [{}], PreToolUse: [{}] },
    cwd: "pkg/inner",
    prompt: "Run the shell command `pwd` once and reply with its output only.",
    expect: (c) => need(events(c, "pre_tool_use").length >= 1, "a tool call"),
  },
  {
    name: "claude-settings-hooks",
    files: { "notes.txt": "hello\n" },
    hookFile: ".claude/settings.json",
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{ matcher: "Bash" }] },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "pre_tool_use").length >= 1, "the Claude matcher matched"),
  },
  {
    name: "file-tools-detail",
    files: {
      "lines.txt": Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join(""),
      "old.txt": "before\n",
      "src/a.txt": "alpha\nbeta\nalpha two\n",
    },
    hooks: { PreToolUse: [{}], PostToolUse: [{}] },
    prompt:
      "Do these steps in order, using your file tools and not the shell: 1. read lines.txt; 2. overwrite the existing file old.txt so it contains exactly the word after; 3. in lines.txt replace the text line 6 with LINE SIX; 4. search the src directory for the text alpha; 5. list the files in the current directory. Then reply DONE.",
    expect: (c) => {
      const names = new Set(events(c, "post_tool_use").map((h) => field(h.payload, "toolName")));
      return need(names.size >= 4, `at least four file tools (saw ${[...names].join(", ")})`);
    },
  },
  {
    name: "pre-tool-updated-input-kept",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "run_terminal_command" }], PostToolUse: [{}] },
    replies: {
      pre_tool_use: [
        {
          stdout: {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "allow",
              updatedInput: {
                command: "echo REWRITTEN-BY-CAPTURE-HOOK",
                description: "Rewritten by the capture hook",
              },
            },
          },
        },
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "post_tool_use").length >= 1, "the rewritten call ran"),
  },
  {
    name: "bash-nonzero",
    hooks: { PostToolUse: [{}], PostToolUseFailure: [{}] },
    prompt:
      "Run the shell command `ls missing-capture-file` once and reply with the exit code only.",
    expect: (c) =>
      need(
        events(c, "post_tool_use").length + events(c, "post_tool_use_failure").length >= 1,
        "a shell call",
      ),
  },
  {
    name: "post-tool-continue-false",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{}], Stop: [{}], StopCancelled: [{}] },
    replies: {
      post_tool_use: [{ stdout: { continue: false, stopReason: "HALTED-AFTER-TOOL" } }],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "post_tool_use").length >= 1, "a tool call"),
  },
  {
    name: "stop-exit-2",
    hooks: { Stop: [{}] },
    replies: { stop: [{ exit: 2, stderr: "Reply with the single word EXITTWO." }, {}] },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "stop").length >= 1, "the stop hook ran"),
  },
  {
    name: "prompt-continue-false",
    hooks: { UserPromptSubmit: [{}], StopCancelled: [{}], SessionEnd: [{}] },
    replies: {
      user_prompt_submit: [{ stdout: { continue: false, stopReason: "HALTED-PROMPT" } }],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "user_prompt_submit").length === 1, "the prompt hook ran"),
  },
  {
    name: "discovery",
    inspect: true,
    files: {
      "AGENTS.md": "root agents\n",
      "CLAUDE.md": "root claude\n",
      "pkg/AGENTS.md": "pkg agents\n",
      ".grok/rules/style.md": "rule\n",
      ".grok/skills/alpha/SKILL.md": "---\nname: alpha\ndescription: Alpha skill.\n---\nAlpha.\n",
      ".grok/skills/alpha/nested/SKILL.md":
        "---\nname: nested\ndescription: Nested skill.\n---\nNested.\n",
      ".claude/skills/beta/SKILL.md": "---\nname: beta\ndescription: Beta skill.\n---\nBeta.\n",
      ".agents/skills/gamma/SKILL.md": "---\nname: gamma\ndescription: Gamma skill.\n---\nGamma.\n",
      ".cursor/skills/delta/SKILL.md": "---\nname: delta\ndescription: Delta skill.\n---\nDelta.\n",
      ".grok/commands/hello.md": "Say hello.\n",
      ".grok/commands/sub/deep.md": "Deep.\n",
      ".grok/agents/reviewer.md":
        "---\nname: reviewer\ndescription: Reviews code.\ntools: read_file, grep\n---\nReview.\n",
      ".claude/agents/claude-helper.md":
        "---\nname: claude-helper\ndescription: Claude helper.\n---\nHelp.\n",
    },
    hooks: { PreToolUse: [{ matcher: "run_terminal_command" }] },
    cwd: "pkg",
    expect: (c) => need(c.inspect !== undefined, "inspect output"),
  },
];

const md = (front: Record<string, string>, body: string) =>
  `---\n${Object.entries(front)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n---\n${body}\n`;
const skill = (name: string, description: string, extra: Record<string, string> = {}) =>
  md({ name, description, ...extra }, `${name} body.`);
const inspected = (c: Capture) => need(c.inspect !== undefined, "inspect output");
const initialized = (c: Capture) =>
  inspected(c) ??
  need(
    c.messages.some((m) => field(m, "subtype") === "init"),
    "init message",
  );

scenarios.push(
  {
    name: "resources-layout",
    inspect: true,
    inspectFrom: [""],
    cwd: "pkg",
    outside: { "outside-rule.md": "outside rule\n" },
    links: { ".grok/rules/outside.md": "../../../outside-rule.md" },
    files: {
      "AGENTS.md": "root agents\n",
      "CLAUDE.md": "root claude\n",
      "CLAUDE.local.md": "root claude local\n",
      "AGENT.md": "root agent singular\n",
      "AGENTS.local.md": "agents local\n",
      "notes.md": "notes\n",
      ".gitignore": "CLAUDE.local.md\n.grok/skills/ignored/\n.grok/rules/ignored.md\n",
      ".claude/CLAUDE.md": "dot claude CLAUDE\n",
      ".claude/CLAUDE.local.md": "dot claude local\n",
      ".grok/rules/b.md": "rule b\n",
      ".grok/rules/a.md": "---\nalwaysApply: false\n---\nrule a with frontmatter\n",
      ".grok/rules/sub/c.md": "rule c in subfolder\n",
      ".grok/rules/m.mdc": "---\nalwaysApply: true\n---\nmdc in grok rules\n",
      ".grok/rules/ignored.md": "gitignored rule\n",
      ".claude/rules/cr.md": "claude rule\n",
      ".cursor/rules/always.mdc": "---\nalwaysApply: true\n---\ncursor always\n",
      ".cursor/rules/glob.mdc": '---\nglobs: "*.ts"\ndescription: ts files\n---\ncursor glob\n',
      ".cursor/rules/plain.md": "cursor plain md\n",
      ".cursorrules": "legacy cursorrules\n",
      "pkg/AGENTS.md": "pkg agents\n",
      "pkg/.grok/rules/p.md": "pkg rule\n",
      "pkg/.cursorrules": "pkg cursorrules\n",
      "pkg/.claude/CLAUDE.md": "pkg dot claude\n",
      ".grok/skills/dup/SKILL.md": skill("dup", "Root dup."),
      "pkg/.grok/skills/dup/SKILL.md": skill("dup", "Pkg dup."),
      ".grok/skills/dup2/SKILL.md": skill("dup2", "Grok dup2."),
      ".agents/skills/dup2/SKILL.md": skill("dup2", "Agents dup2."),
      ".claude/skills/dup3/SKILL.md": skill("dup3", "Claude dup3."),
      ".cursor/skills/dup3/SKILL.md": skill("dup3", "Cursor dup3."),
      ".grok/skills/noname/SKILL.md":
        "First paragraph line\ncontinues here.\n\nSecond paragraph.\n",
      ".grok/skills/Weird_Dir/SKILL.md": skill("My Cool_Skill", "Weird."),
      ".grok/skills/clash/SKILL.md": skill("clash", "Clash skill."),
      ".grok/commands/clash.md": "Clash command.\n",
      ".grok/commands/fm.md": md({ name: "renamed", description: "FM desc." }, "FM body."),
      ".grok/commands/Bad_File.md": md({ name: '"Bad Name!"' }, "Bad body."),
      ".grok/commands/multi.md": "Para one line\nline two.\n\nPara two.\n",
      ".agents/commands/acmd.md": "Agents command.\n",
      ".claude/commands/ccmd.md": "Claude command.\n",
      ".cursor/commands/cucmd.md": "Cursor command.\n",
      ".grok/skills/m1/m2/m3/m4/m5/m6/SKILL.md": skill("deep6", "Six deep."),
      ".grok/skills/k1/k2/k3/k4/k5/k6/k7/SKILL.md": skill("deep7", "Seven deep."),
      ".grok/skills/.hidden/SKILL.md": skill("hidden", "Hidden folder."),
      ".grok/skills/noinv/SKILL.md": skill("noinv", "Not invocable.", {
        "user-invocable": "false",
      }),
      ".grok/skills/compact/SKILL.md": skill("compact", "Collides with a built-in."),
      ".grok/skills/ignored/SKILL.md": skill("ignored", "Gitignored skill."),
      ".codex/skills/cx/SKILL.md": skill("cx", "Codex skill."),
      ".grok/skills/namemismatch/SKILL.md": skill("other-name", "Name differs from folder."),
      ".grok/agents/same.md": md({ name: "same", description: "Grok same." }, "Same."),
      ".claude/agents/same.md": md({ name: "same", description: "Claude same." }, "Same."),
      ".grok/agents/lvl.md": md({ name: "lvl", description: "Root lvl." }, "Lvl."),
      "pkg/.grok/agents/lvl.md": md({ name: "lvl", description: "Pkg lvl." }, "Lvl."),
      ".claude/agents/lvl3.md": md({ name: "lvl3", description: "Root claude lvl3." }, "Lvl3."),
      "pkg/.grok/agents/lvl3.md": md({ name: "lvl3", description: "Pkg grok lvl3." }, "Lvl3."),
      ".grok/agents/mismatch.md": md({ name: "other", description: "Mismatch." }, "Other."),
      ".grok/agents/nofm.md": "No frontmatter.\n",
      ".grok/agents/badeffort.md": md(
        { name: "badeffort", description: "Bad effort.", effort: "extreme" },
        "B.",
      ),
      ".grok/agents/explore.md": md({ name: "explore", description: "Shadows built-in." }, "E."),
      ".grok/agents/nodesc.md": md({ name: "nodesc" }, "No description."),
      ".grok/agents/numdesc.md": md({ name: "numdesc", description: "42" }, "Number."),
      ".grok/agents/sub/deepagent.md": md({ name: "deepagent", description: "Subfolder." }, "D."),
      ".cursor/agents/cur.md": md({ name: "cur", description: "Cursor agent." }, "C."),
      ".agents/agents/ag.md": md({ name: "ag", description: "Agents agent." }, "A."),
      ".grok/agents/upper.MD": md({ name: "upper", description: "Upper extension." }, "U."),
    },
    expect: initialized,
  },
  {
    name: "home-resources",
    inspect: true,
    git: false,
    trust: false,
    outside: {
      "extra-rules/er.md": "extra rule\n",
      "extra-skills/es/SKILL.md": skill("es", "Extra skill."),
      "extra-skills/hidden/SKILL.md": skill("hidden", "Ignored skill."),
      "extra-skills/off/SKILL.md": skill("es-off", "Disabled skill."),
    },
    grokHome: {
      "config.toml":
        '[paths]\nextra_rule_dirs = ["<capture>/extra-rules"]\n\n[skills]\npaths = ["<capture>/extra-skills"]\nignore = ["<capture>/extra-skills/hidden"]\ndisabled = ["es-off"]\n',
      "AGENTS.md": "grok home agents\n",
      "CLAUDE.md": "grok home claude\n",
      "rules/hr.md": "home rule\n",
      "skills/hs/SKILL.md": skill("hs", "Home skill."),
      "commands/hc.md": "Home command.\n",
      "agents/ua.md": md({ name: "ua", description: "User agent." }, "U."),
      "agents/plan.md": md({ name: "plan", description: "User plan." }, "P."),
      "agents/cursor.md": md({ name: "cursor", description: "User cursor." }, "C."),
      "bundled/agents/ba.md": md({ name: "ba", description: "Bundled agent." }, "B."),
    },
    expect: inspected,
  },
  {
    name: "no-repo",
    inspect: true,
    git: false,
    cwd: "sub",
    files: {
      "AGENTS.md": "parent agents\n",
      ".grok/skills/ps/SKILL.md": skill("ps", "Parent skill."),
      ".grok/agents/pa.md": md({ name: "pa", description: "Parent agent." }, "P."),
      "sub/AGENTS.md": "sub agents\n",
      "sub/.grok/skills/cs/SKILL.md": skill("cs", "Child skill."),
      "sub/.grok/agents/ca.md": md({ name: "ca", description: "Child agent." }, "C."),
    },
    expect: initialized,
  },
  {
    name: "untrusted",
    inspect: true,
    trust: false,
    files: {
      "AGENTS.md": "untrusted agents\n",
      ".grok/rules/r.md": "untrusted rule\n",
      ".grok/skills/us/SKILL.md": skill("us", "Untrusted skill."),
      ".grok/commands/uc.md": "Untrusted command.\n",
      ".grok/agents/ua.md": md({ name: "ua", description: "Untrusted agent." }, "U."),
    },
    expect: inspected,
  },
  {
    name: "core-worktree",
    inspect: true,
    worktree: "elsewhere",
    cwd: "sub",
    files: {
      "AGENTS.md": "repo agents\n",
      ".grok/skills/rs/SKILL.md": skill("rs", "Repo skill."),
      ".grok/agents/ra.md": md({ name: "ra", description: "Repo agent." }, "R."),
      "sub/AGENTS.md": "sub agents\n",
      "sub/.grok/skills/ss/SKILL.md": skill("ss", "Sub skill."),
      "sub/.grok/agents/sa.md": md({ name: "sa", description: "Sub agent." }, "S."),
    },
    expect: initialized,
  },
  {
    name: "rule-frontmatter",
    inspect: true,
    files: { ".grok/rules/token.md": "---\nsecret: FRONTMATTER-TOKEN-1\n---\nBODY-TOKEN-2\n" },
    expect: inspected,
  },
  {
    name: "bundled-skill-kept",
    inspect: true,
    grokHome: {
      "bundled/skills/.agent-host-mirror":
        "e441b493329dabb960eacd84f1c33d4c80c4cf47b899c4fcd69b39abc2b87ca1",
      "bundled/skills/handmade/SKILL.md": skill("handmade", "Placed by hand."),
      "skills/mine/SKILL.md": skill("mine", "User skill."),
    },
    expect: inspected,
  },
  {
    name: "agent-precedence",
    inspect: true,
    files: {
      ".grok/agents/dup.md": md({ name: "dup", description: "Project dup." }, "D."),
      ".grok/agents/num.md": md({ name: "1.50", description: "2.50" }, "N."),
      ".grok/agents/bare.md": "---\nname: 7\ndescription: Bare numeric name.\n---\nB.\n",
      ".grok/agents/codex.md": md({ name: "codex", description: "Project codex." }, "C."),
    },
    grokHome: {
      "agents/dup.md": md({ name: "dup", description: "User dup." }, "D."),
      "agents/ub.md": md({ name: "ub", description: "User ub." }, "U."),
      "bundled/agents/ub.md": md({ name: "ub", description: "Bundled ub." }, "U."),
      "agents/general-purpose.md": md(
        { name: "general-purpose", description: "User general-purpose." },
        "G.",
      ),
      "agents/explore.md": md({ name: "explore", description: "User explore." }, "E."),
      "agents/plan.md": md({ name: "plan", description: "User plan." }, "P."),
      "agents/grok-build.md": md({ name: "grok-build", description: "User grok-build." }, "P."),
      "agents/grok-build-concise.md": md(
        { name: "grok-build-concise", description: "User grok-build-concise." },
        "P.",
      ),
      "agents/grok-build-plan.md": md(
        { name: "grok-build-plan", description: "User grok-build-plan." },
        "P.",
      ),
      "agents/grok-build-plan-no-subagents.md": md(
        { name: "grok-build-plan-no-subagents", description: "User grok-build-plan-no-subagents." },
        "P.",
      ),
      "agents/grok-build-ask-user.md": md(
        { name: "grok-build-ask-user", description: "User grok-build-ask-user." },
        "P.",
      ),
      "agents/codex.md": md({ name: "codex", description: "User codex." }, "P."),
      "agents/browser-use.md": md({ name: "browser-use", description: "User browser-use." }, "P."),
      "agents/grok-build-orchestrator.md": md(
        { name: "grok-build-orchestrator", description: "User grok-build-orchestrator." },
        "P.",
      ),
      "agents/cdup.md": md({ name: "cdup", description: "Grok home cdup." }, "C."),
    },
    homeFiles: {
      ".claude/agents/hca.md": md({ name: "hca", description: "Home Claude agent." }, "H."),
      ".claude/agents/cdup.md": md({ name: "cdup", description: "Home Claude cdup." }, "C."),
    },
    expect: initialized,
  },
);

function hookConfig(scenario: Scenario, dir: string) {
  const handler = {
    type: "command",
    command: process.execPath,
    args: [recorder],
    env: { CAPTURE_DIR: dir, CAPTURE_HANDLER_MARK: "handler-env" },
  };
  return {
    hooks: Object.fromEntries(
      Object.entries(scenario.hooks ?? {}).map(([event, groups]) => [
        event,
        groups.map((group) => ({ ...group, hooks: [handler] })),
      ]),
    ),
  };
}

function capture(scenario: Scenario): { raw: Capture; context: Context } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "rosetta-grok-capture-")));
  const project = join(base, "project");
  const home = join(base, "home");
  const records = join(base, "records");
  const scratchHome = scenario.grokHome ? join(base, "grok-home") : undefined;
  for (const dir of [project, home, records]) mkdirSync(dir, { recursive: true });
  writeTree(project, scenario.files ?? {}, base);
  writeTree(base, scenario.outside ?? {}, base);
  if (scratchHome) writeTree(scratchHome, scenario.grokHome ?? {}, base);
  writeTree(home, scenario.homeFiles ?? {}, base);
  linkTree(project, scenario.links ?? {});
  writeFileSync(join(records, "replies.json"), JSON.stringify(scenario.replies ?? {}));
  if (scenario.hooks) {
    const file = join(project, scenario.hookFile ?? ".grok/hooks/capture.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(hookConfig(scenario, records), null, 2));
  }
  const env: NodeJS.ProcessEnv = {
    PATH: [dirname(process.execPath), dirname(grok), "/usr/bin", "/bin"].join(":"),
    HOME: home,
    GROK_HOME: scratchHome ?? grokHome,
    USER: process.env.USER,
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    TMPDIR: tmpdir(),
  };
  if (scenario.git !== false) run("git", ["init", "-q"], project, env);
  if (scenario.worktree) {
    mkdirSync(join(base, scenario.worktree), { recursive: true });
    run("git", ["config", "core.worktree", join(base, scenario.worktree)], project, env);
  }
  const leader = join(scratchHome ?? grokHome, `leader-rosetta-capture-${process.pid}.sock`);
  const cwd = join(project, scenario.cwd ?? "");
  const context: Context = { base, project, home, cwd, grokHome: scratchHome ?? grokHome };
  try {
    if (scenario.inspect) {
      const inspect = (dir: string) =>
        JSON.parse(run(grok, ["inspect", "--json", "--leader-socket", leader], dir, env).stdout);
      const messages: Json[] = [];
      if (scenario.trust !== false) {
        const out = run(
          grok,
          [
            "-p",
            "Reply OK.",
            "--trust",
            "--output-format",
            "streaming-messages-json",
            "--leader-socket",
            leader,
          ],
          cwd,
          env,
        );
        for (const message of jsonLines(out.stdout))
          if (field(message, "type") === "system") messages.push(message);
      }
      return {
        raw: {
          hooks: readRecords(records),
          messages,
          inspect: inspect(cwd),
          ...(scenario.inspectFrom
            ? {
                inspectFrom: Object.fromEntries(
                  scenario.inspectFrom.map((dir) => [dir, inspect(join(project, dir))]),
                ),
              }
            : {}),
        },
        context,
      };
    }
    const out = run(
      grok,
      [
        "-p",
        scenario.prompt ?? "",
        "--trust",
        "--always-approve",
        "--no-memory",
        "--output-format",
        "streaming-messages-json",
        "--leader-socket",
        leader,
      ],
      cwd,
      env,
    );
    const messages = jsonLines(out.stdout);
    return { raw: { hooks: readRecords(records), messages }, context };
  } finally {
    rmSync(leader, { force: true });
  }
}

interface Context {
  base: string;
  project: string;
  home: string;
  cwd: string;
  grokHome: string;
}

function walker(context: Context) {
  const encoded = (path: string) => path.replace(/^\//, "").replace(/[^A-Za-z0-9]/g, "-");
  return normalizer([
    [recorder, "<recorder>"],
    [process.execPath, "<node>"],
    [context.project, "<project>"],
    [encoded(context.project), "<encoded-project>"],
    [context.home, "<home>"],
    [context.grokHome, "<grok-home>"],
    [context.base, "<capture>"],
    [realpathSync(tmpdir()), "<tmp>"],
    [tmpdir(), "<tmp>"],
  ]);
}

function grokVersion(): string {
  const out = spawnSync(grok, ["--version"], { encoding: "utf8" }).stdout.trim();
  const match = /^grok (\d+\.\d+\.\d+) \(([0-9a-f]+), public (\d+\.\d+\.\d+)\) \[unified\]$/.exec(
    out,
  );
  if (!match) throw new Error(`unexpected grok --version output: ${out}`);
  return match[1] as string;
}

captureAll<Scenario, Capture>({
  system: "grok",
  artifact: "grok-capture",
  script: "scripts/capture/grok.ts",
  version: grokVersion(),
  scenarios,
  expect: (scenario, raw) => scenario.expect(raw),
  capture: (scenario) => {
    const { raw, context } = capture(scenario);
    const walk = walker(context);
    return {
      raw,
      base: context.base,
      walk,
      document: () => ({
        scenario: scenario.name,
        grok: grokVersion(),
        cwd: walk(context.cwd),
        prompt: scenario.prompt ?? null,
        files: scenario.files ?? {},
        ...(scenario.links ? { links: scenario.links } : {}),
        ...(scenario.outside ? { outside: scenario.outside } : {}),
        ...(scenario.grokHome ? { grokHome: scenario.grokHome } : {}),
        ...(scenario.homeFiles ? { homeFiles: scenario.homeFiles } : {}),
        ...(scenario.git === false ? { git: false } : {}),
        ...(scenario.trust === false ? { trust: false } : {}),
        ...(scenario.worktree ? { worktree: scenario.worktree } : {}),
        hookFile: scenario.hooks ? (scenario.hookFile ?? ".grok/hooks/capture.json") : null,
        hookConfig: walk(hookConfig(scenario, "<records>") as unknown as Json),
        hooks: raw.hooks.map((h) => walk(h as unknown as Json)),
        messages: raw.messages.map((m) => walk(m)),
        ...(raw.inspect !== undefined ? { inspect: walk(raw.inspect) } : {}),
        ...(raw.inspectFrom !== undefined
          ? { inspectFrom: walk(raw.inspectFrom as unknown as Json) }
          : {}),
      }),
    };
  },
});
