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

  test("AG-16: Antigravity matchers are RE2 anchored to the whole name; '' and '*' match all; \\| is a literal pipe; ' * ' is not trimmed (oracle: agy 1.6.4 hookspec.CompileToolMatcher)", async () => {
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

  test("AG-16 AG-55: RE2 semantics: \\s is [\\t\\n\\f\\r ], . excludes only \\n unless (?s), inline flags apply from where they appear to the end of their group, (?i) folds by simple case folding (Kelvin K, long s), \\p classes, negated POSIX classes, \\x{...} above U+FFFF and (?U) are evaluated (oracle: Go go1.28rc1 src/regexp/syntax/doc.go lines 18-138, the regexp/syntax linked into agy 1.6.4)", async () => {
    await check(
      "antigravity",
      [
        ["a\\sb", "a\tb", true],
        ["a\\sb", "a\u00a0b", false],
        ["a\\sb", "a\vb", false],
        ["[[:space:]]", "\v", true],
        ["a.b", "a\rb", true],
        ["a.b", "a\u2028b", true],
        ["a.b", "a\nb", false],
        ["(?s)a.b", "a\nb", true],
        ["a(?i)b", "aB", true],
        ["a(?i)b", "AB", false],
        ["(?i:a)b", "Ab", true],
        ["(?i:a)b", "AB", false],
        ["(?i)k", "\u212a", true],
        ["(?i)\\w", "\u017f", true],
        ["\\w", "\u017f", false],
        ["(?i)i", "\u0131", false],
        ["(?U)run_.*", "run_command", true],
        ["\\pL+_\\p{Greek}", "run_\u03b1", true],
        ["\\PL", "a", false],
        ["\\p{^Nd}", "1", false],
        ["[[:^alpha:]]x", "1x", true],
        ["[[:^alpha:]]x", "ax", false],
        ["\\x{1F600}", "\u{1F600}", true],
        ["(?m)a$\\nb", "a\nb", true],
        ["a{,2}", "a{,2}", true],
        ["\\12", "\n", true],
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

  test("AG-16: a matcher RE2 rejects is reported and matches nothing; a valid RE2 matcher rosetta does not evaluate is reported, and on a PreToolUse gate still runs for a tool Antigravity would match (oracle: agy 1.6.4 jsonhook.MatchesToolName logs an invalid matcher and does not match; reason: an expression over 1000 characters, which Go's size limits could reject, is not evaluated)", async () => {
    const env = createTestEnv();
    const LONG = `run_command|${"x".repeat(1000)}`;
    try {
      const harness = await loadHarness("antigravity");
      const group = (matcher: string, command: string) => ({
        matcher,
        hooks: [{ type: "command", command }],
      });
      env.write(
        join(env.home, ".gemini", "config", "hooks.json"),
        json({
          m: {
            PreToolUse: [
              group(LONG, "/bin/true long-pre"),
              group("(?=run)run_command", "/bin/true lookahead-pre"),
              group("(a{100}){11}", "/bin/true repeat-pre"),
            ],
            PostToolUse: [group(LONG, "/bin/true long-post")],
          },
        }),
      );
      const ctx = discoveryContext(env);
      const { diagnostics } = harness.hooks.discover(ctx);
      const about = (matcher: string) =>
        diagnostics.filter((d) => d.message.includes(JSON.stringify(matcher)));
      assert.deepEqual(
        about(LONG).map((d) => d.kind),
        ["unsupported", "unsupported"],
        JSON.stringify(diagnostics),
      );
      assert.deepEqual(
        [...about("(?=run)run_command"), ...about("(a{100}){11}")].map((d) => d.kind),
        ["invalid", "invalid"],
        JSON.stringify(diagnostics),
      );
      const handlers = handlersByCommand(harness, ctx);
      const data = toolCallData(env, piCall("bash", { command: "true" }));
      const selects = (command: string) => {
        const handler = handlers.get(command);
        assert.ok(handler, `precondition: ${command} discovered`);
        return harness.hooks.selects(
          handler,
          binding(harness, "PreToolUse"),
          data,
          namedView("run_command"),
        );
      };
      assert.equal(selects("/bin/true long-pre"), true, "the gate is not skipped");
      assert.equal(selects("/bin/true lookahead-pre"), false);
    } finally {
      env.dispose();
    }
  });
});
