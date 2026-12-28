import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, grokHookFile, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, type StartOptions, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

const stopReply = JSON.stringify({ continue: false, stopReason: "the build is red" });

async function stopOn(event: string, responses: NonNullable<StartOptions["responses"]>) {
  const stopper = recorder.script(`stopper-${event}`, { stdout: stopReply });
  const cancelled = recorder.script(`cancelled-${event}`);
  grokHookFile(env, "stop-cancelled", {
    [event]: [{ hooks: [{ command: stopper.command }] }],
    StopCancelled: [{ hooks: [{ command: cancelled.command }] }],
  });
  const session = await startSession({ env, responses });
  await session.prompt("go");
  // Grok reports a cancelled turn off the turn; ending the session first would report teardown instead.
  await nextTick();
  await session.end();
  assert.equal(stopper.runs().length, 1, `precondition: the ${event} hook ran`);
  return {
    inputs: cancelled.runs().map((run) => run.input),
    requests: session.observed.requests.length,
  };
}

test("GK-33 X-25@grok: a PreToolUse continue false ends the turn, which reports StopCancelled with reason hook_stopped by the runtime (oracle: Grok 2.0.30 user guide, Output (Blocking Hooks) and Stop Decision Control, '`hook_stopped` (a `PreToolUse`, `PostToolUse` or `PostToolUseFailure` hook's `continue: false`)'; grok 2.0.30 capture pre-tool-continue-false, stop_cancelled with reason hook_stopped and cancelledBy runtime)", async () => {
  const { inputs, requests } = await stopOn("PreToolUse", [
    toolTurn("bash", { command: "true" }),
    reply("kept going"),
  ]);
  assert.equal(requests, 1, "the turn ended at the stopped call");
  assert.equal(inputs.length, 1, JSON.stringify(inputs));
  assert.equal(inputs[0]?.reason, "hook_stopped");
  assert.equal(inputs[0]?.cancelledBy, "runtime");
});

test("GK-33 X-25@grok: a PostToolUse continue false ends the turn after the call, which reports StopCancelled with reason hook_stopped (oracle: Grok 2.0.30 user guide, PostToolUse Output, 'Ends the turn once the call's hooks have run.', and Stop Decision Control, '`hook_stopped` (a `PreToolUse`, `PostToolUse` or `PostToolUseFailure` hook's `continue: false`)')", async () => {
  const { inputs, requests } = await stopOn("PostToolUse", [
    toolTurn("bash", { command: "true" }),
    reply("kept going"),
  ]);
  assert.equal(requests, 1, "the turn ended after the call");
  assert.equal(inputs.length, 1, JSON.stringify(inputs));
  assert.equal(inputs[0]?.reason, "hook_stopped");
});

test("GK-33 X-25@grok: a UserPromptSubmit continue false blocks the prompt, which reports StopCancelled with reason hook_blocked, not hook_stopped (oracle: Grok 2.0.30 user guide, UserPromptSubmit Decision Control, continue false 'blocks it too, whatever the decision says', and Stop Decision Control, '`hook_blocked` (a `UserPromptSubmit` hook blocked the prompt)'; grok 2.0.30 capture prompt-block, stop_cancelled with reason hook_blocked)", async () => {
  const { inputs, requests } = await stopOn("UserPromptSubmit", [reply("never")]);
  assert.equal(requests, 0, "the prompt was blocked");
  assert.equal(inputs.length, 1, JSON.stringify(inputs));
  assert.equal(inputs[0]?.reason, "hook_blocked");
});
