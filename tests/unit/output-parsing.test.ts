import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type {
  EventData,
  ExecResult,
  Harness,
  HookHandler,
  HookOutcome,
} from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, grokHookFile } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  eventData,
  execResult,
  handlersByCommand,
  loadHarness,
  piCall,
  toolCallData,
  viewsOf,
} from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "UserPromptSubmit",
  "PreCompact",
  "SessionStart",
  "Stop",
];
const bashCall = piCall("bash", { command: "echo hi" });

function dataFor(event: string): EventData {
  switch (event) {
    case "PreToolUse":
      return toolCallData(env, bashCall);
    case "PostToolUse":
      return eventData(env, {
        moment: "tool_result",
        tool: {
          call: bashCall,
          result: { text: "hi", isError: false, details: undefined, durationMs: 3 },
        },
      });
    case "UserPromptSubmit":
      return eventData(env, { moment: "prompt" });
    case "PreCompact":
      return eventData(env, {
        moment: "compact_before",
        compaction: {
          reason: "manual",
          customInstructions: undefined,
          summary: undefined,
          willRetry: false,
        },
      });
    case "SessionStart":
      return eventData(env, { moment: "session_start" });
    default:
      return eventData(env, {
        moment: "settle",
        settle: { outcome: "completed", lastAssistantText: "done", error: undefined },
        stop: { active: false, count: 0 },
      });
  }
}

/** Parses one synthetic run of the harness's handler for `event`. */
function parser(harness: () => Harness, handlers: () => Map<string, HookHandler>, prefix: string) {
  return (event: string, result: Partial<ExecResult>): HookOutcome => {
    const handler = handlers().get(`/bin/true ${prefix}-${event}`);
    assert.ok(handler, `precondition: ${prefix} ${event} handler discovered`);
    const data = dataFor(event);
    const view = data.tool ? viewsOf(harness(), env, data.tool.call)[0] : undefined;
    return harness().hooks.parse(
      handler,
      binding(harness(), event),
      data,
      view,
      execResult(result),
    );
  };
}

const deny = (reason: string) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });

describe("Claude hook output", () => {
  let claude: Harness;
  let handlers: Map<string, HookHandler>;
  before(async () => {
    claude = await loadHarness("claude");
    claudeSettings(
      env,
      join(env.home, ".claude", "settings.json"),
      Object.fromEntries(
        EVENTS.map((event) => [event, [{ hooks: [{ command: `/bin/true cc-${event}` }] }]]),
      ),
    );
    handlers = handlersByCommand(claude, discoveryContext(env));
  });
  const parse = parser(
    () => claude,
    () => handlers,
    "cc",
  );

  test("CC-33: exit 2 blocks with stderr, and a JSON blocking reason printed alongside wins (oracle: Claude hooks docs, Exit code 2)", () => {
    assert.ok(
      parse("PreToolUse", { exitCode: 2, stderr: "from stderr" }).block?.includes("from stderr"),
    );
    const both = parse("PreToolUse", {
      exitCode: 2,
      stderr: "from stderr",
      stdout: deny("from json"),
    });
    assert.ok(both.block?.includes("from json"), both.block);
    assert.ok(!both.block?.includes("from stderr"), both.block);
  });

  test("CC-33: another non-zero exit with valid JSON applies the JSON; without JSON it is a non-blocking failure (oracle: Claude hooks docs, Exit code output)", () => {
    assert.ok(parse("PreToolUse", { exitCode: 1, stdout: deny("json at exit 1") }).block);
    const plain = parse("PreToolUse", { exitCode: 1, stderr: "oops" });
    assert.equal(plain.block, undefined);
    assert.ok(plain.failure !== undefined);
  });

  test("CC-34: plain stdout on exit 0 is context for UserPromptSubmit and SessionStart, PreCompact stdout is compaction instructions, and {-wrapped text that does not parse is a failure (oracle: Claude hooks docs, Exit code 0)", () => {
    assert.ok(
      parse("UserPromptSubmit", { stdout: "remember X" }).context.join("\n").includes("remember X"),
    );
    assert.ok(
      parse("SessionStart", { stdout: "remember Y" }).context.join("\n").includes("remember Y"),
    );
    assert.equal(
      parse("PreCompact", { stdout: "keep the API notes" }).compactInstructions,
      "keep the API notes",
    );
    const broken = parse("UserPromptSubmit", { stdout: "{not json}" });
    assert.ok(broken.failure !== undefined);
    assert.deepEqual(broken.context, []);
  });

  test("CC-35: the deprecated top-level decision accepts only approve and block (oracle: Claude hooks docs, PreToolUse decision control)", () => {
    assert.ok(
      parse("PreToolUse", { stdout: JSON.stringify({ decision: "block", reason: "legacy" }) })
        .block,
    );
    const approve = parse("PreToolUse", { stdout: JSON.stringify({ decision: "approve" }) });
    assert.equal(approve.block, undefined);
    assert.equal(approve.failure, undefined);
    assert.equal(
      parse("PreToolUse", { stdout: JSON.stringify({ decision: "deny", reason: "x" }) }).block,
      undefined,
    );
  });

  test("CC-35: hookSpecificOutput without, or with a different, hookEventName does not decide (oracle: Claude hooks docs, JSON output; Claude Code 2.1.353 missing-field message)", () => {
    const missing = JSON.stringify({
      hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "x" },
    });
    const other = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "x",
      },
    });
    assert.equal(parse("PreToolUse", { stdout: missing }).block, undefined);
    assert.equal(parse("PreToolUse", { stdout: other }).block, undefined);
  });
});

describe("Grok hook output", () => {
  let grok: Harness;
  let handlers: Map<string, HookHandler>;
  before(async () => {
    grok = await loadHarness("grok");
    disableGrokClaudeCompat(env);
    grokHookFile(
      env,
      "outputs",
      Object.fromEntries(
        EVENTS.map((event) => [event, [{ hooks: [{ command: `/bin/true gk-${event}` }] }]]),
      ),
    );
    handlers = handlersByCommand(grok, discoveryContext(env));
  });
  const parse = parser(
    () => grok,
    () => handlers,
    "gk",
  );

  test("GK-22: at exit 2 a deny reply's reason replaces stderr; otherwise the first stderr line is the reason (oracle: Grok 1.0.116 user guide, Output (Blocking Hooks))", () => {
    const both = parse("PreToolUse", {
      exitCode: 2,
      stderr: "from stderr",
      stdout: deny("from json"),
    });
    assert.ok(both.block?.includes("from json") && !both.block.includes("from stderr"), both.block);
    const lines = parse("PreToolUse", { exitCode: 2, stderr: "first line\nsecond line" });
    assert.ok(
      lines.block?.includes("first line") && !lines.block.includes("second line"),
      lines.block,
    );
  });

  test("GK-22: a non-zero exit drops updatedInput (oracle: Grok 1.0.116 user guide, Reading a Hook's Reply)", () => {
    const rewrite = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { command: "echo rewritten" },
      },
    });
    assert.ok(
      parse("PreToolUse", { stdout: rewrite }).updatedInput !== undefined,
      "control: exit 0 rewrites",
    );
    assert.equal(parse("PreToolUse", { exitCode: 1, stdout: rewrite }).updatedInput, undefined);
  });

  test("GK-22: PostToolUse exit 2 feeds stderr to the model (oracle: Grok 1.0.116 user guide, Exit Codes)", () => {
    const outcome = parse("PostToolUse", { exitCode: 2, stderr: "lint failed" });
    const delivered = [
      ...outcome.context,
      ...outcome.messages,
      outcome.replaceOutput ?? "",
      outcome.block ?? "",
    ];
    assert.ok(delivered.join("\n").includes("lint failed"), JSON.stringify(outcome));
  });

  test("GK-22: observe-only events read only a top-level systemMessage, never context (oracle: Grok 1.0.116 user guide, Reading a Hook's Reply)", () => {
    const outcome = parse("SessionStart", {
      stdout: JSON.stringify({
        hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "ignored" },
      }),
    });
    assert.deepEqual(outcome.context, []);
  });

  test("GK-22: a Stop reply decides at any exit code, and a {-reply that fails to parse is a failure (oracle: Grok 1.0.116 user guide, Reading a Hook's Reply)", () => {
    const stop = parse("Stop", {
      exitCode: 1,
      stdout: JSON.stringify({ decision: "block", reason: "keep going" }),
    });
    assert.ok(stop.continueWith?.includes("keep going"), JSON.stringify(stop));
    assert.ok(parse("PreToolUse", { stdout: "{broken" }).failure !== undefined);
  });
});
