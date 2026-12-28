import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import {
  claudeSettings,
  disableGrokClaudeCompat,
  grokHookFile,
  saveTrust,
} from "../support/files.ts";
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
}

test("X-18@grok: Grok PreToolUse handlers run in config order and a deny stops the chain (oracle: Grok 2.0.30 user guide, How a Hook Resolves, 'Handlers in the selected groups run in config order')", async () => {
  const deny = recorder.script("grok-deny", {
    stdout: JSON.stringify({ decision: "deny", reason: "grok says no" }),
  });
  const later = recorder.script("grok-after-deny");
  const file = grokHookFile(env, "chain", {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ command: deny.command }, { command: later.command }] },
    ],
  });
  await touchMarker();
  assert.equal(deny.runs().length, 1);
  assert.equal(later.runs().length, 0, "the handler after the deny did not run");
  assert.equal(existsSync(marker), false);
  rmSync(file);
});

test("GK-36 X-18@grok: a failed run of a failClosed Grok PreToolUse handler denies the call and stops the chain (oracle: Grok 2.0.30 user guide, Key Fields, failClosed, 'On `PreToolUse` and `UserPromptSubmit`, the handlers after it do not run')", async () => {
  const crash = recorder.script("grok-fail-closed", { exit: 1, stderr: "policy server down" });
  const later = recorder.script("grok-after-failure");
  const file = grokHookFile(env, "fail-closed", {
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [{ command: crash.command, failClosed: true }, { command: later.command }],
      },
    ],
  });
  await touchMarker();
  assert.equal(crash.runs().length, 1);
  assert.equal(later.runs().length, 0);
  assert.equal(existsSync(marker), false, "the failure blocked the call");
  rmSync(file);
});

test("X-18@claude: matching Claude hooks all run, and one deny still blocks (oracle: Claude hooks docs, matching hooks run in parallel)", async () => {
  const deny = recorder.script("claude-deny", { exit: 2, stderr: "claude says no" });
  const other = recorder.script("claude-other");
  const settings = claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ command: deny.command }, { command: other.command }] },
    ],
  });
  await touchMarker();
  assert.equal(deny.runs().length, 1);
  assert.equal(other.runs().length, 1, "the second handler ran despite the first one's deny");
  assert.equal(existsSync(marker), false);
  rmSync(settings);
});
