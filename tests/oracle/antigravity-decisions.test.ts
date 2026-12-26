import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { EventData, Harness, HookHandler, HookOutcome } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  execResult,
  loadHarness,
} from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

const FIXTURES = join(repoRoot, "tests/fixtures/upstream/antigravity");
const schemaStrings = readFileSync(join(FIXTURES, "hook-output-schema-strings.txt"), "utf8");
const preToolUse = JSON.parse(
  readFileSync(join(FIXTURES, "pre-tool-use-decisions.json"), "utf8"),
) as {
  block: string[];
  ask: string[];
  proceed: string[];
};

function enumOf(description: string): string[] {
  const line = schemaStrings.split("\n").find((l) => l.includes(description));
  assert.ok(line, `schema string with ${description}`);
  return [...line.matchAll(/enum=([a-z_]+)/g)].map((m) => m[1] ?? "");
}

test("AG-32 AG-51: precondition, the captured agy 1.6.4 schema strings enumerate Stop and PreInvocation outputs (oracle: agy 1.6.4 binary, provenance.json)", () => {
  assert.deepEqual(enumOf("Decision on whether to stop execution"), ["stop", "continue", "block"]);
  assert.deepEqual(enumOf("stop the turn before calling the model"), ["terminate"]);
});

describe("Antigravity hook output parsing", () => {
  const env = createTestEnv();
  after(() => env.dispose());
  let antigravity: Harness;
  const handlers = new Map<string, HookHandler>();

  before(async () => {
    antigravity = await loadHarness("antigravity");
    env.write(
      join(env.home, ".gemini", "config", "hooks.json"),
      json({
        oracle: {
          PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: "/bin/true pre" }] }],
          Stop: [{ type: "command", command: "/bin/true stop" }],
          PreInvocation: [{ type: "command", command: "/bin/true invocation" }],
          SessionStart: [{ type: "command", command: "/bin/true start" }],
        },
      }),
    );
    for (const handler of antigravity.hooks.discover(discoveryContext(env)).handlers) {
      handlers.set(handler.nativeEvent, handler);
    }
  });

  const DATA: Record<string, () => EventData> = {
    PreToolUse: () =>
      eventData(env, {
        moment: "tool_call",
        tool: {
          call: {
            name: "bash",
            callId: "call-1",
            parentCallId: undefined,
            input: { command: "echo hi" },
            mcp: undefined,
            pathExisted: undefined,
          },
        },
      }),
    Stop: () =>
      eventData(env, {
        moment: "settle",
        settle: { outcome: "completed", lastAssistantText: "done", error: undefined },
        stop: { active: false, count: 0 },
      }),
    PreInvocation: () => eventData(env, { moment: "turn_start" }),
    SessionStart: () => eventData(env, { moment: "session_start" }),
  };

  function parse(event: string, output: Record<string, unknown>): HookOutcome {
    const handler = handlers.get(event);
    assert.ok(handler, `precondition: an Antigravity ${event} handler was discovered`);
    const data = DATA[event]?.();
    assert.ok(data);
    const call = data.tool?.call;
    const view = call
      ? antigravity.hooks.toolViews(call, {
          cwd: env.repo,
          homeDir: env.home,
          platform: process.platform,
          resolvePath: (raw) => join(env.repo, raw),
        })[0]
      : undefined;
    return antigravity.hooks.parse(
      handler,
      binding(antigravity, event),
      data,
      view,
      execResult({ stdout: JSON.stringify(output) }),
    );
  }

  test("AG-33: SessionStart hookUserMessage.content and hookEphemeralMessage.content reach the model; a step of no handled type (modelApiContentId alone, or empty) fails the hook (oracle: agy 1.6.4 hooks.BuildInjectedSteps type switch and its error unknown injected step type: %T; hooks.proto HookUserMessage and HookEphemeralMessage content)", () => {
    const outcome = parse("SessionStart", {
      injectSteps: [
        { hookUserMessage: { content: "from hook user" } },
        { hookEphemeralMessage: { content: "from hook ephemeral" } },
      ],
    });
    assert.equal(outcome.failure, undefined);
    assert.deepEqual(outcome.context, ["from hook user", "from hook ephemeral"]);
    for (const step of [{ modelApiContentId: "c1" }, {}]) {
      const failed = parse("SessionStart", { injectSteps: [{ userMessage: "kept?" }, step] });
      assert.ok(failed.failure, JSON.stringify(step));
      assert.deepEqual(failed.context, [], "control: nothing from that hook is injected");
    }
  });

  for (const decision of preToolUse.block) {
    test(`AG-28: PreToolUse decision ${decision} blocks with its reason (oracle: Antigravity hooks docs, PreToolUse output)`, () => {
      const outcome = parse("PreToolUse", { decision, reason: "not here" });
      assert.equal(outcome.failure, undefined);
      assert.ok(outcome.block?.includes("not here"), outcome.block);
    });
  }

  for (const decision of preToolUse.ask) {
    test(`AG-28: PreToolUse decision ${decision} asks (oracle: Antigravity hooks docs, PreToolUse output)`, () => {
      const outcome = parse("PreToolUse", { decision, reason: "confirm" });
      assert.equal(outcome.failure, undefined);
      assert.equal(outcome.block, undefined);
      assert.ok(outcome.ask !== undefined);
    });
  }

  for (const decision of preToolUse.proceed) {
    test(`AG-28 AG-46: PreToolUse decision ${decision} lets the call proceed without a failure (oracle: Antigravity hooks docs, PreToolUse output)`, () => {
      const outcome = parse("PreToolUse", { decision });
      assert.equal(outcome.failure, undefined);
      assert.equal(outcome.block, undefined);
      assert.equal(outcome.ask, undefined);
    });
  }

  test('AG-28: PreToolUse decision "" counts as no decision and the call proceeds (oracle: agy 1.6.4 embedded changelog, empty decision strings handled safely)', () => {
    const outcome = parse("PreToolUse", { decision: "", reason: "x" });
    assert.equal(outcome.failure, undefined);
    assert.equal(outcome.block, undefined);
  });

  for (const decision of ["block", "approve", "DENY"]) {
    test(`AG-28: PreToolUse decision ${JSON.stringify(decision)} is unrecognized and is a failure, not a block (oracle: Antigravity hooks docs, Timeouts and failure behavior)`, () => {
      const outcome = parse("PreToolUse", { decision, reason: "x" });
      assert.ok(outcome.failure !== undefined);
      assert.equal(outcome.block, undefined);
    });
  }

  test("AG-32: Stop decision stop lets the run end (oracle: agy 1.6.4 Stop output schema string)", () => {
    const outcome = parse("Stop", { decision: "stop" });
    assert.equal(outcome.failure, undefined);
    assert.equal(outcome.continueWith, undefined);
  });

  for (const decision of ["continue", "block"]) {
    test(`AG-32: Stop decision ${decision} keeps the run going with the reason (oracle: agy 1.6.4 Stop output schema string, 'continue' or 'block' to continue execution)`, () => {
      const outcome = parse("Stop", { decision, reason: "Not done yet" });
      assert.equal(outcome.failure, undefined);
      assert.ok(outcome.continueWith?.includes("Not done yet"), outcome.continueWith);
    });
  }

  test("AG-32: an unenumerated Stop decision is a failure and does not continue the run (oracle: agy 1.6.4 Stop output schema string, required enum)", () => {
    const outcome = parse("Stop", { decision: "halt", reason: "x" });
    assert.ok(outcome.failure !== undefined);
    assert.equal(outcome.continueWith, undefined);
  });

  test("AG-51: PreInvocation terminationBehavior terminate halts the turn (oracle: agy 1.6.4 PreInvocation output schema string; hooks.proto JSON name)", () => {
    const outcome = parse("PreInvocation", { terminationBehavior: "terminate" });
    assert.equal(outcome.failure, undefined);
    assert.ok(outcome.halt !== undefined);
  });
});
