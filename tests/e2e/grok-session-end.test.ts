import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, grokHookFile, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("X-22@grok X-18@grok: a session's SessionEnd hooks run one after another, so a slow first hook finishes before the second starts (oracle: Grok 2.0.30 user guide, Stop Decision Control, 'it runs a session's `SessionEnd` hooks one after another, each up to its own timeout')", async () => {
  const slow = recorder.script("slow-end", { sleepSeconds: 1 });
  const quick = recorder.script("quick-end");
  grokHookFile(env, "session-end", {
    SessionEnd: [{ hooks: [{ command: slow.command, timeout: 5 }, { command: quick.command }] }],
  });
  const session = await startSession({ env, responses: [reply("done")] });
  await session.prompt("go");
  await session.end();
  assert.equal(slow.runs().length, 1, "precondition: the slow hook ran");
  assert.equal(quick.runs().length, 1, "precondition: the quick hook ran");
  assert.deepEqual(recorder.completionOrder(), ["slow-end", "quick-end"]);
});
