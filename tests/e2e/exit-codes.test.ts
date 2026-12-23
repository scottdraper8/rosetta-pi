import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));
const marker = join(env.repo, "created");

async function touchMarker() {
  rmSync(marker, { force: true });
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: `touch ${marker}` }), reply("done")],
  });
  await session.prompt("create the file");
  await session.end();
  return session;
}

test("CC-33: a Claude PreToolUse hook that exits 2 blocks the call with stderr as the reason (oracle: Claude hooks docs, Exit code 2)", async () => {
  const deny = recorder.script("claude-exit2", { exit: 2, stderr: "claude says no" });
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: deny.command }] }],
  });
  const session = await touchMarker();
  assert.equal(deny.runs().length, 1);
  assert.equal(existsSync(marker), false, "the bash call did not run");
  const seen = session.observed.requests.at(-1)?.map((message) => message.text) ?? [];
  assert.ok(
    seen.some((text) => text.includes("claude says no")),
    "the model received the stderr reason",
  );
  rmSync(join(env.home, ".claude", "settings.json"));
});

test("CX-33 CX-19: a Codex PreToolUse hook that exits 2 with empty stderr is a failure, not a block (oracle: codex-rs/hooks/src/events/pre_tool_use.rs:285-298)", async () => {
  const silent = recorder.script("codex-exit2-silent", { exit: 2 });
  writeCodexUserHooks(env, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: silent.command }] }],
  });
  await touchMarker();
  assert.equal(silent.runs().length, 1);
  assert.equal(existsSync(marker), true, "the bash call ran");
});

test("CX-19: a Codex PreToolUse hook that exits 2 with a stderr reason blocks (control for the empty-stderr case; same source)", async () => {
  const loud = recorder.script("codex-exit2-reason", { exit: 2, stderr: "codex says no" });
  writeCodexUserHooks(env, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: loud.command }] }],
  });
  await touchMarker();
  assert.equal(loud.runs().length, 1);
  assert.equal(existsSync(marker), false);
});
