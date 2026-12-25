import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("CC-37: a Claude PreToolUse reply that denies the call and sets continue false blocks the call and ends the turn (oracle: Claude hooks docs, continue false ends the turn on PreToolUse)", async () => {
  const target = join(env.repo, "never");
  const hook = recorder.script("deny-and-stop", {
    stdout: JSON.stringify({
      continue: false,
      stopReason: "stop here",
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      },
    }),
  });
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: hook.command }] }],
  });
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: `touch ${target}` }), reply("kept going")],
  });
  await session.prompt("go");
  await session.end();
  assert.equal(hook.runs().length, 1);
  assert.equal(existsSync(target), false, "the call was blocked");
  assert.equal(session.observed.requests.length, 1, "no model request after the blocked call");
});
