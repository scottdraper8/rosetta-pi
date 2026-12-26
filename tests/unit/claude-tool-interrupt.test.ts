import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PiToolResult } from "../../src/harnesses/types.ts";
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

const env = createTestEnv();
after(() => env.dispose());

test("CC-31: a tool failure that a hook's stop aborted fires Claude PostToolUseFailure with is_interrupt true, and a user's cancellation fires none (oracle: Claude hooks docs, PostToolUseFailure input, is_interrupt row)", async () => {
  const claude = await loadHarness("claude");
  env.write(
    join(env.home, ".claude", "settings.json"),
    json({
      hooks: { PostToolUseFailure: [{ hooks: [{ type: "command", command: "/bin/true f" }] }] },
    }),
  );
  const handler = handlersByCommand(claude, discoveryContext(env)).get("/bin/true f");
  assert.ok(handler, "precondition: the PostToolUseFailure handler was discovered");
  const failure = binding(claude, "PostToolUseFailure");
  const call = piCall("bash", { command: "sleep 30" });
  const view = viewsOf(claude, env, call)[0];
  const data = (abortedBy: PiToolResult["abortedBy"]) =>
    eventData(env, {
      moment: "tool_result",
      tool: {
        call,
        result: {
          text: "Command aborted",
          isError: true,
          details: undefined,
          durationMs: 5,
          ...(abortedBy ? { abortedBy } : {}),
        },
      },
    });
  assert.equal(failure.when?.(data("hook-halt")), true);
  assert.equal(claude.hooks.payload(handler, failure, data("hook-halt"), view).is_interrupt, true);
  assert.equal(failure.when?.(data("user")), false);
  assert.equal(failure.when?.(data(undefined)), true, "control: an ordinary failure fires it");
  assert.equal(claude.hooks.payload(handler, failure, data(undefined), view).is_interrupt, false);
});
