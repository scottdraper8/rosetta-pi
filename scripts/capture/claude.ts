import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
  root,
  run,
  which,
  writeTree,
} from "./common.ts";

interface Group {
  matcher?: string;
  mark?: string;
  handler?: Record<string, Json>;
}
interface Layer {
  file: string;
  mark: string;
  hooks?: Record<string, Group[]>;
  settings?: Record<string, Json>;
}
interface Scenario {
  name: string;
  files?: Record<string, string>;
  home?: Record<string, string>;
  outside?: Record<string, string>;
  links?: Record<string, string>;
  hooks?: Record<string, Group[]>;
  layers?: Layer[];
  replies?: Record<string, Reply[]>;
  prompt: string;
  cwd?: string;
  git?: boolean;
  args?: string[];
  mcp?: boolean;
  /** Records the files the run left under the scratch home, transcripts and the keychain link aside. */
  recordHome?: boolean;
  expect: (capture: Capture) => string | undefined;
}
interface Capture {
  hooks: HookRecord[];
  messages: Json[];
  context: Json[];
  homeFiles?: string[];
}
interface Context {
  base: string;
  project: string;
  home: string;
  cwd: string;
}

const claude = which(process.env.CLAUDE_BIN ?? "claude");
const mcpServer = join(root, "scripts", "capture", "mcp-server.mjs");
const model = process.env.CAPTURE_MODEL ?? "haiku";
const PLANT = "PLANT-";
const uid = process.getuid?.() ?? 0;
const userSettings = {
  syncClaudeAiSkills: false,
  syncClaudeAiPlugins: false,
  disableClaudeAiConnectors: true,
};

const ALL_EVENTS = [
  "SessionStart",
  "Setup",
  "InstructionsLoaded",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "Notification",
  "MessageDisplay",
  "SubagentStart",
  "SubagentStop",
  "TaskCreated",
  "TaskCompleted",
  "Stop",
  "StopFailure",
  "Interrupt",
  "TeammateIdle",
  "PreCompact",
  "PostCompact",
  "ConfigChange",
  "CwdChanged",
  "FileChanged",
  "SessionEnd",
];
const all = (): Record<string, Group[]> =>
  Object.fromEntries(
    ALL_EVENTS.map((e) => [e, e === "FileChanged" ? [{ matcher: "notes.txt" }] : [{}]]),
  );
const shellPrompt = "Run the shell command `cat notes.txt` once and reply with its output only.";
const echoPrompt =
  "Reply with every word starting with PLANT- that appears anywhere in your context, in the order it appears, one per line, and nothing else.";
const events = (c: Capture, event: string) => c.hooks.filter((h) => h.event === event);
const toolUses = (c: Capture, name: string) =>
  events(c, "PreToolUse").filter((h) => field(h.payload, "tool_name") === name);
const assistantTools = (c: Capture) =>
  c.messages.flatMap((m) => {
    const content = field(field(m, "message"), "content");
    return field(m, "type") === "assistant" && Array.isArray(content)
      ? content.filter((b) => field(b, "type") === "tool_use").map((b) => field(b, "name"))
      : [];
  });
const specific = (event: string, values: Record<string, Json>) => ({
  stdout: { hookSpecificOutput: { hookEventName: event, ...values } },
});
const md = (front: Record<string, string>, body: string) =>
  `---\n${Object.entries(front)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n---\n${body}\n`;
const skill = (name: string, extra: Record<string, string> = {}) =>
  md({ name, description: `${PLANT}SKILL-${name.toUpperCase()}`, ...extra }, `${name} body.`);
const agent = (name: string, description = `${PLANT}AGENT-${name.toUpperCase()}`) =>
  md({ name, description }, `${name} prompt.`);

const scenarios: Scenario[] = [
  {
    name: "lifecycle",
    files: { "notes.txt": "hello\n" },
    hooks: all(),
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length === 1, "one Bash call"),
  },
  {
    name: "file-tools",
    files: {
      "lines.txt": Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join(""),
      "old.txt": "before\n",
      "src/a.txt": "alpha\nbeta\nalpha two\n",
      "src/b.md": "beta\n",
    },
    hooks: { PreToolUse: [{}], PostToolUse: [{}], PostToolUseFailure: [{}] },
    args: ["--allowedTools", "Read Write Edit Grep Glob Bash"],
    prompt:
      "Do these steps in order, one tool call per step, using the Read, Write, Edit, Grep and Glob tools and not the shell unless told: 1. Read lines.txt; 2. Read old.txt; 3. Write old.txt so it contains exactly the word after; 4. Write new.txt containing exactly the word one; 5. Edit lines.txt replacing the text line 6 with LINE SIX; 6. Grep for the pattern alpha in the src directory; 7. Glob for the pattern src/*.txt; 8. run the shell command `ls src`. Then reply DONE.",
    expect: (c) => {
      const names = new Set(events(c, "PostToolUse").map((h) => field(h.payload, "tool_name")));
      const want = ["Read", "Write", "Edit", "Grep", "Glob", "Bash"];
      const missing = want.filter((name) => !names.has(name));
      return need(missing.length === 0, `every file tool ran (missing ${missing.join(", ")})`);
    },
  },
  {
    name: "pre-tool-deny",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}], Stop: [{}] },
    replies: {
      PreToolUse: [
        specific("PreToolUse", {
          permissionDecision: "deny",
          permissionDecisionReason: "DENIED-BY-CAPTURE-HOOK",
        }),
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-ask",
    files: { "notes.txt": "hello\n" },
    hooks: {
      PreToolUse: [{ matcher: "Bash" }],
      PermissionRequest: [{}],
      PermissionDenied: [{}],
      PostToolUse: [{}],
    },
    replies: {
      PreToolUse: [
        specific("PreToolUse", {
          permissionDecision: "ask",
          permissionDecisionReason: "ASKED-BY-CAPTURE-HOOK",
        }),
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-allow",
    hooks: {
      PreToolUse: [{ matcher: "Bash" }],
      PermissionRequest: [{}],
      PermissionDenied: [{}],
      PostToolUse: [{}],
    },
    replies: {
      PreToolUse: [
        specific("PreToolUse", {
          permissionDecision: "allow",
          permissionDecisionReason: "ALLOWED-BY-CAPTURE-HOOK",
        }),
      ],
    },
    prompt: "Run the shell command `touch made.txt` once and reply DONE.",
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-context",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}] },
    replies: {
      PreToolUse: [specific("PreToolUse", { additionalContext: `${PLANT}PRE-CONTEXT` })],
    },
    prompt: `${shellPrompt} Then also repeat any word starting with PLANT- that a hook showed you.`,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "bash-quiet",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    args: ["--allowedTools", "Bash"],
    prompt:
      "Run each of these shell commands exactly as written, one Bash call per command, in this order, and do not combine or skip any: `true`, `mkdir made`, `cp notes.txt copy.txt`, `printf ''`, `grep -q hello notes.txt`, `echo hi > out.txt`, `ls made`, `mv copy.txt moved.txt`, `rm moved.txt`, `rmdir made`, `touch t.txt`, `chmod 644 t.txt`, `ln -s t.txt link.txt`, `cd .`, `export CAPTURE_X=1`, `unset CAPTURE_X`, `sleep 0`, `git add notes.txt`, `mkdir -p a/b && cp notes.txt a/b`, `mkdir m2 && echo hi > m2/x`, `FOO=1 mkdir envd`, `/bin/mkdir absd`, `cp -r a c`, `touch u.txt; ls u.txt >/dev/null`, `mkdir -p q || true`. Then reply DONE.",
    expect: (c) => need(events(c, "PostToolUse").length >= 25, "25 Bash calls"),
  },
  {
    name: "bash-quiet-edges",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    args: ["--allowedTools", "Bash"],
    prompt:
      "Run each of these shell commands exactly as written, one Bash call per command, in this order, and do not combine or skip any: `chgrp staff notes.txt`, `chown \"$USER\" notes.txt`, `umask 022`, `wait`, `source /dev/null`, `. /dev/null`, `alias ll=ls`, `mkdir y; touch y/z`, `mkdir p | cat`, `cd . && mkdir w`, `rm -rf w`, `  mkdir lead`, `mkdir 'two words'`, `cd /`, `cp notes.txt notes.txt 2>/dev/null || true`. Then reply DONE.",
    expect: (c) => need(events(c, "PostToolUse").length >= 15, "15 Bash calls"),
  },
  {
    name: "bash-quiet-operators",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    args: ["--allowedTools", "Bash"],
    prompt:
      "Run each of these shell commands exactly as written, one Bash call per command, in this order, and do not combine or skip any: `mkdir a1 | mkdir a2`, `mkdir b1 || mkdir b2`, `mkdir c1 2>/dev/null`, `mkdir d1 >/dev/null`, `(mkdir f1)`, `mkdir g1 && rm -r g1 && touch g2`, `kill -0 $$`, `mkfifo ff`, `rm -f nothing.txt`, `mkdir e1 & wait`, `cd a1 && ls`, `mkdir -v v1`. Then reply DONE.",
    expect: (c) => need(events(c, "PostToolUse").length >= 12, "12 Bash calls"),
  },
  {
    name: "pre-tool-defer",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}], Stop: [{}], SessionEnd: [{}] },
    replies: { PreToolUse: [specific("PreToolUse", { permissionDecision: "defer" })] },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-legacy-deny",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}] },
    replies: { PreToolUse: [{ stdout: { decision: "deny", reason: "LEGACY-DENY" } }] },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-legacy-block",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}] },
    replies: { PreToolUse: [{ stdout: { decision: "block", reason: "LEGACY-BLOCK" } }] },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-updated-input",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}] },
    replies: {
      PreToolUse: [
        specific("PreToolUse", {
          permissionDecision: "allow",
          updatedInput: { command: "echo REWRITTEN-BY-CAPTURE-HOOK" },
        }),
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "the rewritten call ran"),
  },
  {
    name: "pre-tool-continue-false",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}], Stop: [{}], SessionEnd: [{}] },
    replies: {
      PreToolUse: [{ stdout: { continue: false, stopReason: "HALTED-BY-CAPTURE-HOOK" } }],
    },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "pre-tool-exit-2",
    files: { "notes.txt": "hello\n" },
    hooks: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{}] },
    replies: { PreToolUse: [{ exit: 2, stderr: "BLOCKED-BY-EXIT-2" }] },
    prompt: shellPrompt,
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "post-tool-block",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    replies: { PostToolUse: [{ stdout: { decision: "block", reason: `${PLANT}POST-BLOCK` } }] },
    prompt: `${shellPrompt} Then also repeat any word starting with PLANT- that a hook showed you.`,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "post-tool-context",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    replies: {
      PostToolUse: [specific("PostToolUse", { additionalContext: `${PLANT}POST-CONTEXT` })],
    },
    prompt: `${shellPrompt} Then also repeat any word starting with PLANT- that a hook showed you.`,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "post-tool-updated-output",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    replies: {
      PostToolUse: [
        specific("PostToolUse", {
          updatedToolOutput: {
            stdout: "REPLACED-BY-CAPTURE-HOOK",
            stderr: "",
            interrupted: false,
            isImage: false,
          },
        }),
      ],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "post-tool-updated-output-string",
    files: { "notes.txt": "hello\n" },
    hooks: { PostToolUse: [{ matcher: "Bash" }] },
    replies: {
      PostToolUse: [specific("PostToolUse", { updatedToolOutput: "REPLACED-AS-STRING" })],
    },
    prompt: shellPrompt,
    expect: (c) => need(events(c, "PostToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "post-tool-mcp-output",
    mcp: true,
    hooks: { PreToolUse: [{ matcher: "mcp__capture__echo" }], PostToolUse: [{}] },
    replies: {
      PostToolUse: [specific("PostToolUse", { updatedMCPToolOutput: "REPLACED-MCP-OUTPUT" })],
    },
    args: ["--allowedTools", "mcp__capture__echo"],
    prompt:
      "Call the echo tool of the capture MCP server once with the text hello, then reply with exactly what it returned.",
    expect: (c) =>
      need(
        events(c, "PostToolUse").some(
          (h) => field(h.payload, "tool_name") === "mcp__capture__echo",
        ),
        "an MCP echo call",
      ),
  },
  {
    name: "post-tool-failure",
    hooks: { PostToolUse: [{}], PostToolUseFailure: [{}] },
    prompt:
      "Run the shell command `ls missing-capture-file` once and reply with its exit code only.",
    expect: (c) =>
      need(
        events(c, "PostToolUse").length + events(c, "PostToolUseFailure").length >= 1,
        "a Bash call",
      ),
  },
  {
    name: "post-tool-failure-context",
    hooks: { PostToolUseFailure: [{}] },
    replies: {
      PostToolUseFailure: [
        specific("PostToolUseFailure", { additionalContext: `${PLANT}FAILURE-CONTEXT` }),
      ],
    },
    prompt:
      "Run the shell command `ls missing-capture-file` once. Then reply with its exit code and any word starting with PLANT- that a hook showed you.",
    expect: (c) => need(events(c, "PostToolUseFailure").length >= 1, "a failed Bash call"),
  },
  {
    name: "stop-block",
    hooks: { Stop: [{}] },
    replies: {
      Stop: [{ stdout: { decision: "block", reason: "Reply with the single word AGAIN." } }],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "Stop").length >= 2, "the Stop hook continued the run"),
  },
  {
    name: "stop-context",
    hooks: { Stop: [{}] },
    replies: {
      Stop: [
        specific("Stop", {
          additionalContext: `${PLANT}STOP-CONTEXT: also reply with the single word CONTEXT.`,
        }),
        {},
      ],
    },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "Stop").length >= 1, "the Stop hook ran"),
  },
  {
    name: "stop-exit-2",
    hooks: { Stop: [{}] },
    replies: { Stop: [{ exit: 2, stderr: "Reply with the single word EXITTWO." }, {}] },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "Stop").length >= 1, "the Stop hook ran"),
  },
  {
    name: "prompt-block",
    hooks: { UserPromptSubmit: [{}], Stop: [{}], SessionEnd: [{}] },
    replies: { UserPromptSubmit: [{ stdout: { decision: "block", reason: "BLOCKED-PROMPT" } }] },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "UserPromptSubmit").length === 1, "the prompt hook ran"),
  },
  {
    name: "prompt-exit-2",
    hooks: { UserPromptSubmit: [{}], Stop: [{}] },
    replies: { UserPromptSubmit: [{ exit: 2, stderr: "BLOCKED-BY-EXIT-2" }] },
    prompt: "Reply with the single word START.",
    expect: (c) => need(events(c, "UserPromptSubmit").length === 1, "the prompt hook ran"),
  },
  {
    name: "prompt-context",
    hooks: { UserPromptSubmit: [{ mark: "context" }, { mark: "plain" }] },
    replies: {
      "context/UserPromptSubmit": [
        specific("UserPromptSubmit", { additionalContext: `${PLANT}PROMPT-CONTEXT` }),
      ],
      "plain/UserPromptSubmit": [{ stdout: `${PLANT}PROMPT-PLAIN-STDOUT` }],
    },
    prompt: echoPrompt,
    expect: (c) => need(events(c, "UserPromptSubmit").length === 2, "both prompt hooks ran"),
  },
  {
    name: "session-start",
    hooks: { SessionStart: [{}], PreToolUse: [{ matcher: "Bash" }] },
    replies: {
      SessionStart: [
        {
          ...specific("SessionStart", { additionalContext: `${PLANT}START-CONTEXT` }),
          envFile: `export CAPTURE_PLANTED_ENV=${PLANT}ENV-FILE\n`,
        },
      ],
    },
    args: ["--allowedTools", "Bash"],
    prompt:
      "Run the shell command `printenv CAPTURE_PLANTED_ENV` once. Then reply with its output and every word starting with PLANT- that appears in your context.",
    expect: (c) => need(toolUses(c, "Bash").length >= 1, "a Bash call"),
  },
  {
    name: "session-start-plain",
    hooks: { SessionStart: [{}] },
    replies: { SessionStart: [{ stdout: `${PLANT}START-PLAIN-STDOUT` }] },
    prompt: echoPrompt,
    expect: (c) => need(events(c, "SessionStart").length === 1, "the session hook ran"),
  },
  {
    name: "hook-cwd",
    files: { "notes.txt": "hello\n", "pkg/inner/keep.txt": "x\n" },
    cwd: "pkg/inner",
    layers: [
      { file: "<project>/.claude/settings.json", mark: "root-project", hooks: cwdHooks() },
      { file: "<project>/.claude/settings.local.json", mark: "root-local", hooks: cwdHooks() },
      { file: "<project>/pkg/inner/.claude/settings.json", mark: "cwd-project", hooks: cwdHooks() },
      {
        file: "<project>/pkg/inner/.claude/settings.local.json",
        mark: "cwd-local",
        hooks: cwdHooks(),
      },
    ],
    prompt: "Run the shell command `pwd` once and reply with its output only.",
    expect: (c) => need(events(c, "PreToolUse").length >= 1, "a Bash call"),
  },
  {
    name: "settings-dedupe",
    files: { "notes.txt": "hello\n" },
    layers: [
      { file: "<home>/.claude/settings.json", mark: "same", hooks: { PreToolUse: [{}] } },
      { file: "<project>/.claude/settings.json", mark: "same", hooks: { PreToolUse: [{}] } },
      { file: "<project>/.claude/settings.local.json", mark: "local", hooks: { PreToolUse: [{}] } },
    ],
    prompt: shellPrompt,
    expect: (c) => need(assistantTools(c).includes("Bash"), "a Bash call"),
  },
  {
    name: "disable-all-hooks",
    files: { "notes.txt": "hello\n" },
    layers: [
      { file: "<home>/.claude/settings.json", mark: "user", hooks: { PreToolUse: [{}] } },
      {
        file: "<project>/.claude/settings.json",
        mark: "project",
        hooks: { PreToolUse: [{}] },
        settings: { disableAllHooks: true },
      },
    ],
    prompt: shellPrompt,
    expect: (c) => need(assistantTools(c).includes("Bash"), "a Bash call"),
  },
  {
    name: "disable-all-hooks-local-false",
    files: { "notes.txt": "hello\n" },
    layers: [
      { file: "<home>/.claude/settings.json", mark: "user", hooks: { PreToolUse: [{}] } },
      {
        file: "<project>/.claude/settings.json",
        mark: "project",
        hooks: { PreToolUse: [{}] },
        settings: { disableAllHooks: true },
      },
      {
        file: "<project>/.claude/settings.local.json",
        mark: "local",
        settings: { disableAllHooks: false },
      },
    ],
    prompt: shellPrompt,
    expect: (c) => need(assistantTools(c).includes("Bash"), "a Bash call"),
  },
  {
    name: "memory-layout",
    cwd: "pkg/inner",
    outside: { "CLAUDE.md": `${PLANT}ABOVE-REPO\n` },
    home: {
      ".claude/CLAUDE.md": `${PLANT}USER-CLAUDE\n`,
      ".claude/rules/user-rule.md": `${PLANT}USER-RULE\n`,
    },
    files: {
      "CLAUDE.md": `${PLANT}ROOT-CLAUDE\n\n<!-- ${PLANT}HTML-COMMENT -->\n\nSee @docs/one.md and \`@docs/skip.md\`.\n\n\`\`\`\n@docs/fenced.md\n\`\`\`\n`,
      ".claude/CLAUDE.md": `${PLANT}ROOT-DOT-CLAUDE\n`,
      "CLAUDE.local.md": `${PLANT}ROOT-LOCAL\n`,
      "AGENTS.md": `${PLANT}ROOT-AGENTS\n`,
      "docs/one.md": `${PLANT}IMPORT-ONE @two.md\n`,
      "docs/two.md": `${PLANT}IMPORT-TWO @three.md\n`,
      "docs/three.md": `${PLANT}IMPORT-THREE @four.md\n`,
      "docs/four.md": `${PLANT}IMPORT-FOUR @five.md\n`,
      "docs/five.md": `${PLANT}IMPORT-FIVE @six.md\n`,
      "docs/six.md": `${PLANT}IMPORT-SIX\n`,
      "docs/skip.md": `${PLANT}IMPORT-CODE-SPAN\n`,
      "docs/fenced.md": `${PLANT}IMPORT-FENCED\n`,
      ".claude/rules/b.md": `${PLANT}RULE-B\n`,
      ".claude/rules/a.md": `${PLANT}RULE-A\n`,
      ".claude/rules/sub/c.md": `${PLANT}RULE-SUB-C\n`,
      ".claude/rules/paths.md": `---\npaths:\n  - "src/**/*.ts"\n---\n${PLANT}RULE-PATHS\n`,
      ".claude/rules/front.md": `---\ndescription: ${PLANT}RULE-FRONT-DESCRIPTION\n---\n${PLANT}RULE-FRONT-BODY\n`,
      "pkg/AGENTS.md": `${PLANT}PKG-AGENTS\n`,
      "pkg/.claude/rules/pkg-rule.md": `${PLANT}PKG-RULE\n`,
      "pkg/inner/CLAUDE.md": `${PLANT}INNER-CLAUDE\n`,
      "pkg/inner/deeper/CLAUDE.md": `${PLANT}BELOW-CWD\n`,
    },
    layers: [
      {
        file: "<project>/pkg/inner/.claude/settings.json",
        mark: "cwd",
        hooks: { InstructionsLoaded: [{}] },
      },
    ],
    prompt: echoPrompt,
    expect: (c) => need(events(c, "InstructionsLoaded").length > 0, "instructions loaded"),
  },
  {
    name: "memory-imports",
    home: { ".claude/home-import.md": `${PLANT}HOME-IMPORT\n` },
    files: {
      "CLAUDE.md": `${PLANT}ROOT-CLAUDE\n\nSee @docs/one.md, @~/.claude/home-import.md and \`@docs/skip.md\`.\n\n\`\`\`\n@docs/fenced.md\n\`\`\`\n\nAlso @docs/missing.md and @docs/trailing.md.\n`,
      "CLAUDE.local.md": `${PLANT}ROOT-LOCAL @docs/one.md\n`,
      "docs/one.md": `${PLANT}IMPORT-ONE @two.md\n`,
      "docs/two.md": `${PLANT}IMPORT-TWO @three.md\n`,
      "docs/three.md": `${PLANT}IMPORT-THREE @four.md\n`,
      "docs/four.md": `${PLANT}IMPORT-FOUR @five.md\n`,
      "docs/five.md": `${PLANT}IMPORT-FIVE @six.md\n`,
      "docs/six.md": `${PLANT}IMPORT-SIX\n`,
      "docs/skip.md": `${PLANT}IMPORT-CODE-SPAN\n`,
      "docs/fenced.md": `${PLANT}IMPORT-FENCED\n`,
      "docs/trailing.md": `${PLANT}IMPORT-TRAILING-DOT\n`,
      ".claude/rules/imp.md": `${PLANT}RULE-IMPORTS @../../docs/six.md\n`,
    },
    hooks: { InstructionsLoaded: [{}] },
    prompt: echoPrompt,
    expect: (c) => need(events(c, "InstructionsLoaded").length > 0, "instructions loaded"),
  },
  {
    name: "agents-md",
    cwd: "pkg",
    files: {
      "AGENTS.md": `${PLANT}ROOT-AGENTS\n`,
      ".claude/AGENTS.md": `${PLANT}ROOT-DOT-CLAUDE-AGENTS\n`,
      "AGENTS.override.md": `${PLANT}ROOT-AGENTS-OVERRIDE\n`,
      ".agents/AGENTS.md": `${PLANT}DOT-AGENTS\n`,
      "pkg/AGENTS.md": `${PLANT}PKG-AGENTS\n`,
      "pkg/sub/AGENTS.md": `${PLANT}SUB-AGENTS\n`,
      "pkg/sub/f.txt": "f\n",
    },
    layers: [
      {
        file: "<project>/pkg/.claude/settings.json",
        mark: "cwd",
        hooks: { InstructionsLoaded: [{}] },
      },
    ],
    args: ["--allowedTools", "Read"],
    prompt: `Read sub/f.txt once with the Read tool. Then ${echoPrompt.charAt(0).toLowerCase()}${echoPrompt.slice(1)}`,
    expect: (c) => need(assistantTools(c).includes("Read"), "a Read call"),
  },
  {
    name: "nested-memory",
    files: {
      "CLAUDE.md": `${PLANT}ROOT-CLAUDE\n`,
      "sub/CLAUDE.md": `${PLANT}SUB-CLAUDE\n`,
      "sub/CLAUDE.local.md": `${PLANT}SUB-LOCAL\n`,
      "sub/f.txt": "f\n",
      "sub/.claude/skills/lazy/SKILL.md": skill("lazy"),
      "agentsonly/AGENTS.md": `${PLANT}NESTED-AGENTS\n`,
      "agentsonly/g.txt": "g\n",
      ".claude/rules/ts.md": `---\npaths:\n  - "**/*.ts"\n---\n${PLANT}RULE-TS\n`,
      ".claude/rules/py.md": `---\npaths: "**/*.py, **/*.pyi"\n---\n${PLANT}RULE-PY\n`,
      "src/x.ts": "export {};\n",
      "src/y.py": "pass\n",
      "deep/CLAUDE.md": `${PLANT}BASH-VIEW\n`,
      "deep/h.txt": "h\n",
    },
    hooks: { InstructionsLoaded: [{}], PreToolUse: [{}] },
    args: ["--allowedTools", "Read Bash"],
    prompt:
      "Do these steps in order, one tool call each: 1. Read sub/f.txt; 2. Read agentsonly/g.txt; 3. Read src/x.ts; 4. Read src/y.py; 5. run the shell command `cat deep/h.txt`. Then reply with every word starting with PLANT- that appears anywhere in your context, in order, one per line.",
    expect: (c) => {
      const reads = assistantTools(c).filter((name) => name === "Read").length;
      return need(reads >= 4 && assistantTools(c).includes("Bash"), "four reads and a Bash call");
    },
  },
  {
    name: "resources",
    cwd: "pkg",
    outside: { ".claude/skills/above/SKILL.md": skill("above") },
    home: {
      ".claude/skills/dup/SKILL.md": md(
        { name: "dup", description: `${PLANT}SKILL-DUP-USER` },
        "User dup.",
      ),
      ".claude/skills/personal/SKILL.md": skill("personal"),
      ".claude/commands/hc.md": md({ description: `${PLANT}COMMAND-HC` }, "Home command."),
      ".claude/agents/ua.md": agent("ua"),
      ".claude/agents/reviewer.md": agent("reviewer", `${PLANT}AGENT-REVIEWER-USER`),
    },
    files: {
      ".claude/skills/alpha/SKILL.md": skill("alpha"),
      ".claude/skills/dup/SKILL.md": md(
        { name: "dup", description: `${PLANT}SKILL-DUP-PROJECT` },
        "Project dup.",
      ),
      ".claude/skills/Folder_Name/SKILL.md": skill("renamed"),
      ".claude/skills/noname/SKILL.md": `First paragraph ${PLANT}SKILL-NONAME.\n`,
      ".claude/skills/hidden-model/SKILL.md": skill("hidden-model", {
        "disable-model-invocation": "true",
      }),
      ".claude/skills/no-user/SKILL.md": skill("no-user", { "user-invocable": "false" }),
      ".claude/skills/group/inner/SKILL.md": skill("two-deep"),
      "pkg/.claude/skills/beta/SKILL.md": skill("beta"),
      "pkg/sub/.claude/skills/lazy/SKILL.md": skill("lazy"),
      ".claude/commands/hello.md": md({ description: `${PLANT}COMMAND-HELLO` }, "Say hello."),
      ".claude/commands/frontend/component.md": md(
        { description: `${PLANT}COMMAND-COMPONENT` },
        "Make a component.",
      ),
      ".claude/commands/alpha.md": md({ description: `${PLANT}COMMAND-ALPHA` }, "Alpha command."),
      ".claude/commands/plain.md": `${PLANT}COMMAND-PLAIN first line.\n\nSecond paragraph.\n`,
      ".claude/agents/reviewer.md": agent("reviewer", `${PLANT}AGENT-REVIEWER-ROOT`),
      "pkg/.claude/agents/reviewer.md": agent("reviewer", `${PLANT}AGENT-REVIEWER-PKG`),
      ".claude/agents/sub/deep.md": agent("deep"),
      ".claude/agents/named.md": agent("other-name"),
      ".claude/agents/nofm.md": `No frontmatter ${PLANT}AGENT-NOFM.\n`,
      ".claude/agents/nodesc.md": md({ name: "nodesc" }, `${PLANT}AGENT-NODESC body.`),
    },
    prompt: "Reply with the single word OK.",
    expect: (c) =>
      need(
        c.messages.some((m) => field(m, "subtype") === "init"),
        "init message",
      ),
  },
  {
    name: "bundled-skills",
    home: { ".claude/skills/mine/SKILL.md": skill("mine") },
    recordHome: true,
    prompt: "Reply with the single word OK.",
    expect: (c) =>
      need(
        c.messages.some((m) => field(m, "subtype") === "init") &&
          c.context.some((entry) => JSON.stringify(entry).includes("skill_listing")),
        "init message and skill listing",
      ),
  },
];

function cwdHooks(): Record<string, Group[]> {
  return { SessionStart: [{}], PreToolUse: [{}] };
}

function handler(mark: string, extra: Record<string, Json> = {}) {
  return { type: "command", command: process.execPath, args: [recorder, mark], ...extra };
}

function layersOf(scenario: Scenario): Layer[] {
  return (
    scenario.layers ??
    (scenario.hooks
      ? [{ file: "<project>/.claude/settings.json", mark: "project", hooks: scenario.hooks }]
      : [])
  );
}

function settingsFor(layer: Layer): Record<string, Json> {
  const hooks = layer.hooks
    ? {
        hooks: Object.fromEntries(
          Object.entries(layer.hooks).map(([event, groups]) => [
            event,
            groups.map((group) => ({
              ...(group.matcher !== undefined ? { matcher: group.matcher } : {}),
              hooks: [handler(group.mark ?? layer.mark, group.handler)],
            })),
          ]),
        ),
      }
    : {};
  return { ...(layer.settings ?? {}), ...hooks };
}

function settingsFiles(scenario: Scenario): Record<string, Record<string, Json>> {
  const files: Record<string, Record<string, Json>> = {
    "<home>/.claude/settings.json": { ...userSettings },
  };
  for (const layer of layersOf(scenario))
    files[layer.file] = { ...(files[layer.file] ?? {}), ...settingsFor(layer) };
  return files;
}

function authenticate(home: string) {
  if (process.platform === "darwin") {
    mkdirSync(join(home, "Library"), { recursive: true });
    symlinkSync(join(homedir(), "Library", "Keychains"), join(home, "Library", "Keychains"));
    return;
  }
  const credentials = join(homedir(), ".claude", ".credentials.json");
  if (existsSync(credentials)) {
    mkdirSync(join(home, ".claude"), { recursive: true });
    symlinkSync(credentials, join(home, ".claude", ".credentials.json"));
  }
}

function transcriptContext(home: string, prompt: string): Json[] {
  const projects = join(home, ".claude", "projects");
  if (!existsSync(projects)) return [];
  const out: Json[] = [];
  for (const dir of readdirSync(projects))
    for (const file of readdirSync(join(projects, dir)).filter((f) => f.endsWith(".jsonl")))
      for (const entry of jsonLines(readFileSync(join(projects, dir, file), "utf8"))) {
        const type = field(entry, "type");
        if (type === "attachment") {
          const attachment = field(entry, "attachment");
          if (!JSON.stringify(attachment).includes(PLANT)) continue;
          out.push({ attachment: planted(attachment ?? null) });
        } else if (type === "api-request-blob") {
          const message = field(entry, "message");
          const role = String(field(message, "role"));
          const content = field(message, "content");
          const blocks = Array.isArray(content) ? content : [{ type: "text", text: content ?? "" }];
          for (const block of blocks) {
            const text = field(block, "text");
            if (!JSON.stringify(block).includes(PLANT) || text === prompt) continue;
            if (typeof text !== "string") out.push({ role, block });
            else if (text.length <= EXCERPT_LIMIT) out.push({ role, text });
            else out.push({ role, excerpts: excerpts(text) });
          }
        }
      }
  return out;
}

const EXCERPT_LIMIT = 4000;

function excerpts(text: string): string[] {
  const out: string[] = [];
  let from = text.indexOf(PLANT);
  while (from >= 0) {
    const start = Math.max(0, text.lastIndexOf("\n\n", from) + 1);
    const end = text.indexOf("\n\n", from);
    out.push(text.slice(start, end < 0 ? undefined : end).trim());
    from = text.indexOf(PLANT, end < 0 ? text.length : end);
  }
  return out;
}

function planted(attachment: Json): Json {
  const kind = field(attachment, "type");
  if (kind === "skill_listing" && typeof field(attachment, "content") === "string")
    return {
      ...(attachment as Record<string, Json>),
      content: String(field(attachment, "content"))
        .split("\n")
        .filter((line) => line.includes(PLANT))
        .join("\n"),
    };
  if (kind === "agent_listing_delta") {
    const lines = field(attachment, "addedLines");
    return {
      ...(attachment as Record<string, Json>),
      addedLines: Array.isArray(lines)
        ? lines.filter((line) => typeof line === "string" && line.includes(PLANT))
        : null,
    };
  }
  return attachment;
}

const DROPPED = new Set([
  "usage",
  "modelUsage",
  "model_usage_since_last_result",
  "capabilities",
  "signature",
]);

function trim(value: Json): Json {
  if (Array.isArray(value)) return value.map(trim);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !DROPPED.has(key))
        .map(([key, item]) => [key, trim(item)]),
    );
  return value;
}

function kept(message: Json): boolean {
  const type = field(message, "type");
  if (type === "system")
    return !["commands_changed", "thinking_tokens"].includes(String(field(message, "subtype")));
  return type === "assistant" || type === "user" || type === "result";
}

function capture(scenario: Scenario): { raw: Capture; context: Context } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "rosetta-claude-capture-")));
  const project = join(base, "project");
  const home = join(base, "home");
  const records = join(base, "records");
  for (const dir of [project, home, records]) mkdirSync(dir, { recursive: true });
  writeTree(project, scenario.files ?? {}, base);
  writeTree(base, scenario.outside ?? {}, base);
  writeTree(home, scenario.home ?? {}, base);
  linkTree(project, scenario.links ?? {});
  const place = (file: string) =>
    file.replace("<project>", project).replace("<home>", home).replace("<capture>", base);
  for (const [file, settings] of Object.entries(settingsFiles(scenario))) {
    mkdirSync(dirname(place(file)), { recursive: true });
    writeFileSync(place(file), JSON.stringify(settings, null, 2));
  }
  writeFileSync(join(records, "replies.json"), JSON.stringify(scenario.replies ?? {}));
  authenticate(home);
  const env: NodeJS.ProcessEnv = {
    PATH: ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    HOME: home,
    USER: process.env.USER,
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    TMPDIR: tmpdir(),
    SHELL: "/bin/bash",
    DISABLE_AUTOUPDATER: "1",
    CAPTURE_DIR: records,
  };
  if (scenario.git !== false) run("git", ["init", "-q"], project, env);
  const args = [
    "-p",
    scenario.prompt,
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    ...(scenario.args ?? []),
  ];
  if (scenario.mcp) {
    const config = join(base, "mcp.json");
    writeFileSync(
      config,
      JSON.stringify({
        mcpServers: { capture: { command: process.execPath, args: [mcpServer] } },
      }),
    );
    args.push("--mcp-config", config, "--strict-mcp-config");
  }
  const cwd = join(project, scenario.cwd ?? "");
  const out = run(claude, args, cwd, env);
  const messages = jsonLines(out.stdout).filter(kept).map(trim);
  const result = messages.find((m) => field(m, "type") === "result");
  if (field(result, "terminal_reason") === "api_error")
    throw new Error(`${scenario.name}: the model request failed: ${field(result, "result")}`);
  return {
    raw: {
      hooks: readRecords(records),
      messages,
      context: transcriptContext(home, scenario.prompt),
      ...(scenario.recordHome ? { homeFiles: filesUnder(home) } : {}),
    },
    context: { base, project, home, cwd },
  };
}

const UNRECORDED = new Set(["Library", join(".claude", "projects")]);

function filesUnder(home: string, dir = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(home, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (UNRECORDED.has(path)) continue;
    if (entry.isDirectory()) out.push(...filesUnder(home, path));
    else out.push(path);
  }
  return out.sort();
}

function walker(context: Context) {
  const encoded = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");
  return normalizer([
    [recorder, "<recorder>"],
    [mcpServer, "<mcp-server>"],
    [process.execPath, "<node>"],
    [encoded(context.cwd), "<encoded-cwd>"],
    [context.project, "<project>"],
    [context.home, "<home>"],
    [context.base, "<capture>"],
    [`/private/tmp/claude-${uid}`, "<claude-tmp>"],
    [`/tmp/claude-${uid}`, "<claude-tmp>"],
    [realpathSync(tmpdir()), "<tmp>"],
    [tmpdir(), "<tmp>"],
  ]);
}

const VOLATILE_ENV = new Set(["CLAUDE_PID", "CLAUDE_CODE_MESSAGING_SOCKET"]);

function steady(record: HookRecord): HookRecord {
  return {
    ...record,
    env: Object.fromEntries(
      Object.entries(record.env).map(([name, value]) => [
        name,
        VOLATILE_ENV.has(name) ? "<volatile>" : value,
      ]),
    ),
  };
}

function claudeVersion(): string {
  const out = run(claude, ["--version"], tmpdir(), { PATH: "/usr/bin:/bin" }).stdout.trim();
  const match = /^(\d+\.\d+\.\d+) \(Claude Code\)$/.exec(out);
  if (!match) throw new Error(`unexpected claude --version output: ${out}`);
  return match[1] as string;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

captureAll<Scenario, Capture>({
  system: "claude",
  artifact: "claude-capture",
  script: "scripts/capture/claude.ts",
  version: claudeVersion(),
  scenarios,
  expect: (scenario, raw) => scenario.expect(raw),
  guard: (text) => {
    if (text.includes("userEmail")) return "the capture holds the account's email context";
    const email = EMAIL.exec(text);
    return email ? `the capture holds an email address at ${email.index}` : undefined;
  },
  capture: (scenario) => {
    const { raw, context } = capture(scenario);
    const walk = walker(context);
    return {
      raw,
      base: context.base,
      walk,
      document: () => ({
        scenario: scenario.name,
        claude: claudeVersion(),
        model,
        cwd: walk(context.cwd),
        prompt: scenario.prompt,
        args: scenario.args ?? [],
        files: scenario.files ?? {},
        ...(scenario.home ? { home: scenario.home } : {}),
        ...(scenario.outside ? { outside: scenario.outside } : {}),
        ...(scenario.links ? { links: scenario.links } : {}),
        ...(scenario.git === false ? { git: false } : {}),
        ...(scenario.mcp ? { mcp: true } : {}),
        settings: walk(settingsFiles(scenario) as unknown as Json),
        hooks: raw.hooks.map((h) => walk(steady(h) as unknown as Json)),
        messages: raw.messages.map((m) => walk(m)),
        context: raw.context.map((c) => walk(c)),
        ...(raw.homeFiles
          ? { homeFiles: raw.homeFiles.map((file) => file.replace(/\d{10,}/g, "<timestamp>")) }
          : {}),
      }),
    };
  },
});
