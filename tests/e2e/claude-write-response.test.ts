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
const first = recorder.script("claude-post-first");
const second = recorder.script("claude-post-second");
claudeSettings(env, join(env.home, ".claude", "settings.json"), {
  PostToolUse: [
    { matcher: "Write", hooks: [{ command: first.command }] },
    { matcher: "Write", hooks: [{ command: second.command }] },
  ],
});

async function write(path: string): Promise<unknown[]> {
  const before = [first.runs().length, second.runs().length];
  const session = await startSession({
    env,
    responses: [toolTurn("write", { path, content: "new\n" }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  assert.equal(session.observed.toolResults[0]?.isError, false, "precondition: the write ran");
  const runs = [...first.runs().slice(before[0]), ...second.runs().slice(before[1])];
  assert.equal(runs.length, 2, "precondition: both PostToolUse handlers ran once");
  return runs.map((run) => (run.input?.tool_response as Record<string, unknown> | undefined)?.type);
}

test("CC-30: every PostToolUse handler of one Write to an existing file sees tool_response.type update, and a new file gives create (oracle: sdk-tools.d.ts FileWriteOutput, type create or update)", async () => {
  const existing = env.write(join(env.repo, "existing.txt"), "old\n");
  assert.deepEqual(await write(existing), ["update", "update"]);
  assert.deepEqual(await write(join(env.repo, "fresh.txt")), ["create", "create"]);
});
