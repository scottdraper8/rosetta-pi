import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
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

const codexBash = recorder.script("codex-post-bash");
const codexEdit = recorder.script("codex-post-edit");
const grokPost = recorder.script("grok-post");
const claudePost = recorder.script("claude-post");
const claudeFailure = recorder.script("claude-post-failure");
const claudeDeny = recorder.script("claude-deny", { exit: 2, stderr: "denied" });
const observers = [codexBash, codexEdit, grokPost, claudePost, claudeFailure];

writeCodexUserHooks(env, {
  PostToolUse: [
    { matcher: "Bash", hooks: [{ command: codexBash.command }] },
    { matcher: "Edit", hooks: [{ command: codexEdit.command }] },
  ],
});
grokHookFile(env, "post", { PostToolUse: [{ hooks: [{ command: grokPost.command }] }] });
const claudeFile = join(env.home, ".claude", "settings.json");
const observingClaude = {
  PostToolUse: [{ matcher: "*", hooks: [{ command: claudePost.command }] }],
  PostToolUseFailure: [{ matcher: "*", hooks: [{ command: claudeFailure.command }] }],
};
claudeSettings(env, claudeFile, observingClaude);

async function runTool(name: string, args: Parameters<typeof toolTurn>[1]) {
  const before = observers.map((hook) => hook.runs().length);
  const session = await startSession({ env, responses: [toolTurn(name, args), reply("done")] });
  await session.prompt("go");
  await session.end();
  const counts = Object.fromEntries(
    observers.map((hook, i) => [hook.name, hook.runs().length - (before[i] ?? 0)]),
  );
  return { session, counts };
}

test("CX-11 GK-31 CC-31: a bash call that exits non-zero fires Codex PostToolUse, Grok PostToolUse and Claude PostToolUseFailure (oracles: codex-rs/core/src/tools/registry.rs:1132 with shell success_for_logging = true; Grok 2.0.30 user guide, Hook Events, 'a non-zero `run_terminal_command` exit', and grok 2.0.30 capture bash-nonzero, post_tool_use for exit_code 1; Claude hooks docs, PostToolUseFailure)", async () => {
  const { session, counts } = await runTool("bash", { command: "exit 3" });
  assert.equal(session.observed.toolResults[0]?.isError, true, "precondition: Pi reports an error");
  assert.deepEqual(counts, {
    "codex-post-bash": 1,
    "codex-post-edit": 0,
    "grok-post": 1,
    "claude-post": 0,
    "claude-post-failure": 1,
  });
});

test("CX-11: a failed edit does not fire Codex PostToolUse (oracle: codex-rs/core/src/tools/registry.rs:1132, payload only when success)", async () => {
  const file = env.write(join(env.repo, "notes.txt"), "alpha\n");
  const { session, counts } = await runTool("edit", {
    path: file,
    edits: [{ oldText: "absent", newText: "beta" }],
  });
  assert.equal(session.observed.toolResults[0]?.isError, true, "precondition: the edit failed");
  assert.equal(counts["codex-post-edit"], 0);
  assert.equal(counts["claude-post-failure"], 1);
});

test("CC-31 CX-11 GK-31: a call blocked by a PreToolUse hook fires no post-tool event in any harness (oracle: Pi emits no tool_result for a blocked call; Claude hooks docs, PostToolUseFailure does not fire for permission denials)", async () => {
  claudeSettings(env, claudeFile, {
    ...observingClaude,
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: claudeDeny.command }] }],
  });
  const { session, counts } = await runTool("bash", { command: "true" });
  assert.equal(claudeDeny.runs().length, 1, "precondition: the deny hook ran");
  assert.deepEqual(session.observed.toolResults, []);
  assert.deepEqual(Object.values(counts), [0, 0, 0, 0, 0]);
});
