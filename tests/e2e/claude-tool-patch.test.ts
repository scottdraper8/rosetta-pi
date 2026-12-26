import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
const recorder = new Recorder(join(env.root, "hooks"));
const post = recorder.script("claude-post-patch");
const gate = recorder.script("claude-pre-status");
claudeSettings(env, join(env.home, ".claude", "settings.json"), {
  PostToolUse: [{ matcher: "Edit|Write", hooks: [{ command: post.command }] }],
  PreToolUse: [
    { matcher: "Bash", hooks: [{ command: gate.command, statusMessage: "Checking the command" }] },
  ],
});

test("CC-30: Edit and Write tool_response carry originalFile, the file's text before the call, and structuredPatch hunks of the change (oracle: sdk-tools.d.ts FileEditOutput and FileWriteOutput)", async () => {
  const edited = env.write(join(env.repo, "edited.txt"), "a\nb\nc\n");
  const written = env.write(join(env.repo, "written.txt"), "one\ntwo\n");
  const session = await startSession({
    env,
    responses: [
      toolTurn("edit", { path: edited, edits: [{ oldText: "b", newText: "B" }] }),
      toolTurn("write", { path: written, content: "one\nTWO\n" }),
      reply("done"),
    ],
  });
  await session.prompt("go");
  await session.end();
  const [edit, write] = post
    .runs()
    .map((run) => run.input?.tool_response as Record<string, unknown> | undefined);
  assert.ok(edit && write, "precondition: PostToolUse ran for the edit and the write");
  assert.equal(edit.originalFile, "a\nb\nc\n");
  assert.deepEqual(edit.structuredPatch, [
    { oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [" a", "-b", "+B", " c"] },
  ]);
  assert.equal(write.originalFile, "one\ntwo\n");
  assert.deepEqual(write.structuredPatch, [
    { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [" one", "-two", "+TWO"] },
  ]);
});

test("CC-15: a synchronous hook's statusMessage is Pi's working message while it runs, and the default returns after (oracle: Claude hooks docs, Common fields, statusMessage)", async () => {
  const session = await startSession({
    env,
    confirm: true,
    responses: [toolTurn("bash", { command: "true" }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  assert.equal(gate.runs().length, 1, "precondition: the PreToolUse hook ran");
  const at = session.workingMessages.indexOf("Checking the command");
  assert.ok(at >= 0, "the status message was shown");
  assert.equal(session.workingMessages[at + 1], undefined, "then the default came back");
  assert.equal(session.workingMessages.length, at + 2);
});
