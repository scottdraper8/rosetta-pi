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

const EVENTS = ["SessionStart", "PreToolUse", "PostToolUse", "Stop"] as const;

describe("Claude hook payloads", () => {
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

  function payload(event: string, data: EventData): Record<string, unknown> {
    const handler = handlers.get(`/bin/true ${event}`);
    assert.ok(handler, `precondition: ${event} handler discovered`);
    const call = data.tool?.call;
    const view = call ? viewsOf(claude, env, call)[0] : undefined;
    return claude.hooks.payload(handler, binding(claude, event), data, view);
  }

  test("CC-28: PreToolUse, PostToolUse and Stop input carries the session's model and context window, and SessionStart input carries the model (oracle: Claude hooks docs, Common input fields, model and context_window rows)", () => {
    const model = "claude-opus-4-8";
    const contextWindow = 200000;
    const call = piCall("bash", { command: "ls" });
    const result = { text: "a.txt", isError: false, details: undefined, durationMs: 4 };
    const inputs: Record<(typeof EVENTS)[number], EventData> = {
      SessionStart: eventData(env, {
        moment: "session_start",
        model,
        contextWindow,
        prompt: undefined,
      }),
      PreToolUse: eventData(env, { moment: "tool_call", model, contextWindow, tool: { call } }),
      PostToolUse: eventData(env, {
        moment: "tool_result",
        model,
        contextWindow,
        tool: { call, result },
      }),
      Stop: eventData(env, {
        moment: "settle",
        model,
        contextWindow,
        settle: { outcome: "completed", lastAssistantText: "done", error: undefined },
        stop: { active: false, count: 0 },
      }),
    };
    for (const event of EVENTS) {
      const input = payload(event, inputs[event]);
      assert.equal(input.hook_event_name, event, `precondition: ${event} payload`);
      assert.equal(input.model, model, `${event} carries model`);
      if (event !== "SessionStart") {
        assert.deepEqual(
          input.context_window,
          { context_window_size: contextWindow },
          `${event} carries context_window`,
        );
      }
    }
  });
});
