import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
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

  test("CC-44: the folder holding CLAUDE_ENV_FILE does not outlive the Pi process (reason: rosetta creates it under the shared temp directory, which Claude Code does not use)", () => {
    const harnessModule = pathToFileURL(join(process.cwd(), "tests", "support", "harness.ts")).href;
    const script = `
      const { loadHarness } = await import(${JSON.stringify(harnessModule)});
      const claude = await loadHarness("claude");
      const session = { id: "exit-check", file: undefined, cwd: process.cwd(), launchCwd: process.cwd(), startReason: "startup", mode: "print", hasUI: false };
      const data = { moment: "session_start", session, model: undefined, contextWindow: undefined, prompt: undefined, turn: undefined };
      console.log(claude.hooks.env({ nativeEvent: "SessionStart" }, data).set.CLAUDE_ENV_FILE);
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
    });
    assert.equal(run.status, 0, run.stderr);
    const file = run.stdout.trim();
    assert.ok(file.length > 0, "precondition: the child set CLAUDE_ENV_FILE");
    assert.equal(existsSync(file), false, `${file} was left behind`);
  });
});
