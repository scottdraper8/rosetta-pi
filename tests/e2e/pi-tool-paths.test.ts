import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const pre = recorder.script("claude-pre-write");
const post = recorder.script("claude-post-write");
claudeSettings(env, join(env.home, ".claude", "settings.json"), {
  PreToolUse: [{ matcher: "Write", hooks: [{ command: pre.command }] }],
  PostToolUse: [{ matcher: "Write", hooks: [{ command: post.command }] }],
});

test("PI-22 CC-22 CC-30: a Write of `@notes.md` or of a name holding U+3000 names the file Pi wrote as written, not the existing file without `@` or with a plain space (oracle: the files Pi's own write tool created; path-utils.js resolveToCwd)", async () => {
  const ideographic = "会議　メモ.md";
  const plain = env.write(join(env.repo, "会議 メモ.md"), "old\n");
  const bare = env.write(join(env.repo, "notes.md"), "old\n");
  const session = await startSession({
    env,
    responses: [
      toolTurn("write", { path: "@notes.md", content: "new\n" }),
      toolTurn("write", { path: ideographic, content: "new\n" }),
      reply("done"),
    ],
  });
  await session.prompt("go");
  await session.end();

  assert.deepEqual(
    session.observed.toolResults.map((result) => result.isError),
    [false, false],
    "precondition: both writes ran",
  );
  assert.equal(readFileSync(join(env.repo, "@notes.md"), "utf8"), "new\n", "Pi wrote `@notes.md`");
  assert.equal(
    readFileSync(join(env.repo, ideographic), "utf8"),
    "new\n",
    "Pi wrote the U+3000 name",
  );
  assert.equal(readFileSync(bare, "utf8"), "old\n", "control: Pi left notes.md alone");
  assert.equal(readFileSync(plain, "utf8"), "old\n", "control: Pi left the plain-space name alone");

  const written = [join(env.repo, "@notes.md"), join(env.repo, ideographic)];
  assert.deepEqual(
    pre
      .runs()
      .map((run) => (run.input?.tool_input as Record<string, unknown> | undefined)?.file_path),
    written,
  );
  assert.deepEqual(
    post
      .runs()
      .map((run) => (run.input?.tool_response as Record<string, unknown> | undefined)?.type),
    ["create", "create"],
  );
});
