import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Harness, HookHandler } from "../../src/harnesses/types.ts";
import { createTestEnv, json, type TestEnv } from "../support/env.ts";
import { claudeSettings, grokHookFile } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  handlersByCommand,
  loadHarness,
  namedView,
  piCall,
  toolCallData,
} from "../support/harness.ts";

type Vector = [matcher: string, name: string, matches: boolean];

/** Writes one PreToolUse handler per vector and checks `selects` against each vector's tool name. */
async function check(
  id: "claude" | "grok" | "antigravity",
  vectors: Vector[],
  write: (env: TestEnv, groups: { matcher: string; command: string }[]) => void,
) {
  const env = createTestEnv();
  try {
    const harness: Harness = await loadHarness(id);
    const groups = vectors.map(([matcher], i) => ({ matcher, command: `/bin/true m${i}` }));
    write(env, groups);
    const handlers = handlersByCommand(harness, discoveryContext(env));
    const pre = binding(harness, "PreToolUse");
    vectors.forEach(([matcher, name, matches], i) => {
      const handler: HookHandler | undefined = handlers.get(`/bin/true m${i}`);
      assert.ok(handler, `precondition: handler for matcher ${JSON.stringify(matcher)} discovered`);
      const data = toolCallData(env, piCall("bash", { command: "true" }));
      assert.equal(
        harness.hooks.selects(handler, pre, data, namedView(name)),
        matches,
        `${JSON.stringify(matcher)} vs ${name}`,
      );
    });
  } finally {
    env.dispose();
  }
}

describe("hook matcher grammars", () => {
  test("CC-18: Claude matchers: '' and '*' match all; letters, digits, _, -, spaces, comma and | form an exact list split on | or comma; anything else is an unanchored regex (oracle: Claude hooks docs, Matcher patterns)", async () => {
    await check(
      "claude",
      [
        ["", "Bash", true],
        ["*", "Write", true],
        ["Bash", "Bash", true],
        ["Bas", "Bash", false],
        ["Edit|Write", "Write", true],
        ["Edit, Write", "Write", true],
        ["Edit , Write", "Edit", true],
        ["Edit,Write", "Read", false],
        ["Notebook.*", "NotebookEdit", true],
        ["mcp__.*", "mcp__github__search", true],
        ["ash$", "Bash", true],
        ["^Ba", "Bash", true],
      ],
      (env, groups) =>
        claudeSettings(env, join(env.home, ".claude", "settings.json"), {
          PreToolUse: groups.map((g) => ({ matcher: g.matcher, hooks: [{ command: g.command }] })),
        }),
    );
  });

  test("GK-10: Grok matchers: '' and '*' match all; the exact-list alphabet splits on | or comma with surrounding spaces ignored; anything else is an unanchored regex (oracle: Grok 1.0.116 user guide, Matcher Syntax)", async () => {
    await check(
      "grok",
      [
        ["", "Bash", true],
        ["*", "Edit", true],
        ["Bash", "Bash", true],
        ["Bas", "Bash", false],
        [" Bash , Edit ", "Edit", true],
        ["Read|Write", "Write", true],
        ["Read|Write", "Edit", false],
        ["mcp__.*", "mcp__github__search", true],
        ["ash$", "Bash", true],
      ],
      (env, groups) =>
        grokHookFile(env, "matchers", {
          PreToolUse: groups.map((g) => ({ matcher: g.matcher, hooks: [{ command: g.command }] })),
        }),
    );
  });

  test("AG-16: Antigravity matchers are RE2 anchored to the whole name; '' and '*' match all; \\| is a literal pipe; ' * ' is not trimmed (oracle: agy 1.6.1 hookspec.CompileToolMatcher)", async () => {
    await check(
      "antigravity",
      [
        ["", "run_command", true],
        ["*", "view_file", true],
        ["run_command", "run_command", true],
        ["run", "run_command", false],
        ["command", "run_command", false],
        ["run_command|view_file", "view_file", true],
        ["run_command\\|view_file", "run_command", false],
        ["run_command\\|view_file", "view_file", false],
        ["run_.*", "run_command", true],
        [" * ", "run_command", false],
        ["(", "run_command", false],
      ],
      (env, groups) =>
        env.write(
          join(env.home, ".gemini", "config", "hooks.json"),
          json({
            matchers: {
              PreToolUse: groups.map((g) => ({
                matcher: g.matcher,
                hooks: [{ type: "command", command: g.command }],
              })),
            },
          }),
        ),
    );
  });
});
