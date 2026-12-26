import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { EventData, Harness, HookHandler } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  handlersByCommand,
  loadHarness,
  piCall,
  viewsOf,
} from "../support/harness.ts";
import { importSource } from "../support/source.ts";

const { piAnthropicEffort } = await importSource<typeof import("../../src/pi.ts")>("pi.ts");

const EVENTS = ["SessionStart", "PreToolUse", "PostToolUse", "Stop"] as const;

describe("Claude effort input", () => {
  const env = createTestEnv();
  after(() => env.dispose());
  let claude: Harness;
  let handlers: Map<string, HookHandler>;

  before(async () => {
    claude = await loadHarness("claude");
    const hooks = Object.fromEntries(
      EVENTS.map((event) => [
        event,
        [{ hooks: [{ type: "command", command: `/bin/true ${event}` }] }],
      ]),
    );
    env.write(join(env.home, ".claude", "settings.json"), json({ hooks }));
    handlers = handlersByCommand(claude, discoveryContext(env));
  });

  function input(event: (typeof EVENTS)[number], reasoning: NonNullable<EventData["reasoning"]>) {
    const handler = handlers.get(`/bin/true ${event}`);
    assert.ok(handler, `precondition: ${event} handler discovered`);
    const call = piCall("bash", { command: "ls" });
    const result = { text: "", isError: false, details: undefined, durationMs: 1 };
    const data = eventData(env, {
      moment: event === "SessionStart" ? "session_start" : "tool_call",
      ...(event === "PreToolUse" ? { tool: { call } } : {}),
      ...(event === "PostToolUse" ? { tool: { call, result } } : {}),
      settle: { outcome: "completed", lastAssistantText: "", error: undefined },
      reasoning,
    });
    const view = data.tool ? viewsOf(claude, env, call)[0] : undefined;
    return claude.hooks.payload(handler, binding(claude, event), data, view);
  }

  test("CC-27: effort.level is the response's own level when it is one of Claude's, else the effort Pi's Anthropic adapter sent, else absent, and only on tool-context events (oracle: Claude hooks docs, Common input fields, effort row)", () => {
    const reported = { level: "high", providerLevel: "max", anthropicEffort: "high" };
    const foreign = { level: "minimal", providerLevel: "minimal", anthropicEffort: "low" };
    const none = { level: "medium", providerLevel: "minimal", anthropicEffort: undefined };
    for (const event of ["PreToolUse", "PostToolUse", "Stop"] as const) {
      assert.deepEqual(input(event, reported).effort, { level: "max" }, `${event} reported level`);
      assert.deepEqual(input(event, foreign).effort, { level: "low" }, `${event} Pi's effort`);
      assert.equal("effort" in input(event, none), false, `${event} without a Claude level`);
    }
    assert.equal("effort" in input("SessionStart", reported), false, "SessionStart");
  });
});

test("PI-38 CC-27: the effort Pi's Anthropic Messages adapter sends for each thinking level on an adaptive-thinking model (oracle: pi-ai dist/api/anthropic-messages.js mapThinkingLevelToEffort and streamSimpleWith)", () => {
  const adaptive = { api: "anthropic-messages", compat: { forceAdaptiveThinking: true } };
  const expected: Record<string, string | undefined> = {
    off: undefined,
    minimal: "low",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "high",
    max: "high",
  };
  for (const [level, effort] of Object.entries(expected))
    assert.equal(piAnthropicEffort(adaptive, level), effort, level);
  assert.equal(
    piAnthropicEffort({ ...adaptive, thinkingLevelMap: { xhigh: "xhigh", max: null } }, "xhigh"),
    "xhigh",
    "a model's thinkingLevelMap entry wins",
  );
  assert.equal(
    piAnthropicEffort({ ...adaptive, thinkingLevelMap: { max: null } }, "max"),
    "high",
    "a null map entry falls back to the default",
  );
  assert.equal(
    piAnthropicEffort({ api: "anthropic-messages" }, "high"),
    undefined,
    "budget thinking",
  );
  assert.equal(
    piAnthropicEffort({ api: "openai-responses", compat: { forceAdaptiveThinking: true } }, "high"),
    undefined,
    "another API",
  );
});
