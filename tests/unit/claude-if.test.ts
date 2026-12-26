import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Harness, HookHandler, PiToolCall } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  eventData,
  handlersByCommand,
  loadHarness,
  namedView,
  piCall,
  toolCallData,
  viewsOf,
} from "../support/harness.ts";

const RULES = [
  "Bash(git *)",
  "Bash(ls *)",
  "Grep(TODO)",
  "Read(!sample.env)",
  "mcp__github__*",
  "mcp__*",
];

describe("Claude `if` permission-rule filters", () => {
  const env = createTestEnv();
  after(() => env.dispose());
  let claude: Harness;
  let handlers: Map<string, HookHandler>;

  before(async () => {
    claude = await loadHarness("claude");
    claudeSettings(env, join(env.home, ".claude", "settings.json"), {
      PreToolUse: RULES.map((rule, i) => ({
        hooks: [{ command: `/bin/true if${i}`, if: rule }],
      })),
      UserPromptSubmit: [{ hooks: [{ command: "/bin/true prompt-if", if: "Bash(git *)" }] }],
    });
    handlers = handlersByCommand(claude, discoveryContext(env));
  });

  function runs(rule: string, call: PiToolCall): boolean {
    const handler = handlers.get(`/bin/true if${RULES.indexOf(rule)}`);
    assert.ok(handler, `precondition: handler with if ${rule} discovered`);
    const [view] = viewsOf(claude, env, call);
    return claude.hooks.selects(
      handler,
      binding(claude, "PreToolUse"),
      toolCallData(env, call),
      view,
    );
  }

  const bash = (command: string) => piCall("bash", { command });

  const CASES: [rule: string, call: PiToolCall, expected: boolean, why: string][] = [
    ["Bash(git *)", bash("git push"), true, "plain match"],
    ["Bash(git *)", bash("FOO=bar git push"), true, "leading assignments are stripped"],
    ["Bash(git *)", bash("ls && git push"), true, "each subcommand is checked"],
    ["Bash(git *)", bash("echo $(git status)"), true, "commands inside $() are checked"],
    ["Bash(git *)", bash("echo `git status`"), true, "commands inside backticks are checked"],
    ["Bash(git *)", bash("ls -la"), false, "no subcommand matches"],
    ["Bash(ls *)", bash("ls"), true, "a trailing ' *' also matches the bare command"],
    ["Bash(git *)", bash('echo "unterminated'), true, "an unsplittable command runs the hook"],
    ["Grep(TODO)", piCall("grep", { pattern: "TODO" }), true, "Grep tests its pattern"],
    ["Grep(TODO)", piCall("grep", { pattern: "FIXME" }), false, "Grep tests its pattern"],
  ];

  for (const [rule, call, expected, why] of CASES) {
    test(`CC-20: if ${rule} on ${JSON.stringify(call.input)} ${expected ? "runs" : "skips"}: ${why} (oracle: Claude hooks docs, How if patterns match Bash commands; hooks guide, Filter by tool name and arguments)`, () => {
      assert.equal(runs(rule, call), expected);
    });
  }

  test("CC-20: a path pattern starting with ! is a gitignore negation that carves nothing out on its own, so it selects no file (oracle: Claude permissions docs, Special characters and ! negation)", () => {
    for (const path of ["sample.env", "!sample.env", "other.env"])
      assert.equal(runs("Read(!sample.env)", piCall("read", { path })), false, path);
  });

  test("CC-20: a tool-name glob counts only after a glob-free mcp__<server>__ prefix, as in allow rules (oracle: Claude permissions docs, Tool name wildcards; hooks docs, if dir/** matches as an allow rule)", () => {
    const view = namedView("mcp__github__search");
    const handler = (rule: string) => handlers.get(`/bin/true if${RULES.indexOf(rule)}`);
    const select = (rule: string, shown = view) => {
      const found = handler(rule);
      assert.ok(found, `precondition: handler with if ${rule} discovered`);
      return claude.hooks.selects(found, binding(claude, "PreToolUse"), eventData(env), shown);
    };
    assert.equal(select("mcp__github__*"), true);
    assert.equal(select("mcp__github__*", namedView("mcp__slack__search")), false);
    assert.equal(select("mcp__*"), false);
  });

  test("CC-20: on Windows a drive path is normalized to POSIX form, so //c/**/.env selects a .env anywhere on drive C (oracle: Claude permissions docs, Where a pattern anchors, Windows)", () => {
    const winEnv = { ...env, repo: "C:\\Users\\alice\\proj" };
    claudeSettings(env, join(env.home, ".claude", "settings.json"), {
      PreToolUse: [
        { hooks: [{ command: "/bin/true win-drive", if: "Read(//c/**/.env)" }] },
        { hooks: [{ command: "/bin/true win-relative", if: "Read(.env)" }] },
      ],
    });
    const found = handlersByCommand(claude, discoveryContext(env, { platform: "win32" }));
    const data = eventData(winEnv);
    const view = namedView("Read", { file_path: "C:\\Users\\alice\\proj\\sub\\.env" });
    for (const command of ["/bin/true win-drive", "/bin/true win-relative"]) {
      const handler = found.get(command);
      assert.ok(handler, `precondition: ${command} discovered`);
      assert.equal(claude.hooks.selects(handler, binding(claude, "PreToolUse"), data, view), true);
    }
    const other = namedView("Read", { file_path: "D:\\Users\\alice\\proj\\.env" });
    const drive = found.get("/bin/true win-drive") as HookHandler;
    assert.equal(
      claude.hooks.selects(drive, binding(claude, "PreToolUse"), data, other),
      false,
      "control: another drive does not match //c/",
    );
  });

  test("CC-53 CC-20: a handler with if on a non-tool event does not run (oracle: Claude hooks docs, Common fields, if row)", () => {
    const handler = handlers.get("/bin/true prompt-if");
    assert.ok(handler, "precondition: UserPromptSubmit handler discovered");
    const data = eventData(env, { moment: "prompt" });
    assert.equal(
      claude.hooks.selects(handler, binding(claude, "UserPromptSubmit"), data, undefined),
      false,
    );
  });
});
