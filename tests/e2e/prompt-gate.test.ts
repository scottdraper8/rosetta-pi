import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

afterEach(() => {
  rmSync(join(env.home, ".claude", "settings.json"), { force: true });
  rmSync(join(env.codexHome, "hooks.json"), { force: true });
});

async function submit() {
  const session = await startSession({ env, responses: [reply("answer")] });
  await session.prompt("please answer");
  await session.end();
  return session.faux.state.callCount;
}

test("CC-41: a Claude UserPromptSubmit decision block rejects the prompt before any model request (oracle: Claude hooks docs, UserPromptSubmit decision control)", async () => {
  const hook = recorder.script("claude-block", {
    stdout: JSON.stringify({ decision: "block", reason: "not now" }),
  });
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    UserPromptSubmit: [{ hooks: [{ command: hook.command }] }],
  });
  assert.equal(await submit(), 0);
  assert.equal(hook.runs().length, 1);
});

test("CX-19: a Codex UserPromptSubmit decision block without a reason is an invalid output and the prompt proceeds (oracle: codex-rs/hooks/src/engine/output_parser.rs:275-280, events/user_prompt_submit.rs:194-199)", async () => {
  const hook = recorder.script("codex-block-no-reason", {
    stdout: JSON.stringify({ decision: "block" }),
  });
  writeCodexUserHooks(env, { UserPromptSubmit: [{ hooks: [{ command: hook.command }] }] });
  assert.equal(await submit(), 1);
  assert.equal(hook.runs().length, 1);
});

test("CX-19: a Codex UserPromptSubmit continue false stops the prompt (oracle: codex-rs/hooks/src/events/user_prompt_submit.rs:184-187 and its test continue_false_preserves_context_for_later_turns)", async () => {
  const hook = recorder.script("codex-continue-false", {
    stdout: JSON.stringify({ continue: false, stopReason: "pause" }),
  });
  writeCodexUserHooks(env, { UserPromptSubmit: [{ hooks: [{ command: hook.command }] }] });
  assert.equal(await submit(), 0);
  assert.equal(hook.runs().length, 1);
});
