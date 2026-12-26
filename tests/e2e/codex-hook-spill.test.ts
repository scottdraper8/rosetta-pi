import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
saveTrust(env, env.repo, true);
const temp = join(env.root, "tmp");
process.env.TMPDIR = temp;
const recorder = new Recorder(join(env.root, "hooks"));

const LARGE = "hook output ".repeat(1_000);
const UNLIMITED = "unlimited hook output ".repeat(1_000).trim();
const large = recorder.script("codex-large", { stdout: LARGE });
const unlimited = recorder.script("codex-unlimited", {
  stdout: JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: UNLIMITED },
  }),
});

let prompt = "";
let sessionId = "";

before(async () => {
  writeCodexUserHooks(env, {
    SessionStart: [
      {
        hooks: [
          { command: large.command },
          { command: unlimited.command, additionalContextLimit: 0 },
        ],
      },
    ],
  });
  const session = await startSession({ env, responses: [reply("done")] });
  await session.prompt("hello");
  await session.end();
  prompt = session.observed.systemPrompts[0] ?? "";
  sessionId = String(large.runs()[0]?.input?.session_id ?? "");
});

test("X-15@codex: SessionStart context over 2,500 approximate tokens is saved under <temp>/hook_outputs/<thread id>/ and replaced by a head/tail preview with the file's path, while a handler with additionalContextLimit 0 keeps its text whole (oracle: codex-rs/hooks/src/output_spill.rs:13, :47-51, :65-91, :130-135; output_spill_tests.rs:34-49, :52-86)", () => {
  assert.ok(sessionId, "precondition: the SessionStart hook ran");
  assert.ok(prompt.includes(UNLIMITED), "a zero limit delivers the context whole");
  assert.equal(prompt.includes(LARGE.trim()), false, "the large context is not delivered whole");
  assert.ok(prompt.includes("tokens truncated"), "the preview marks the cut");
  const saved = /Full hook output saved to: (\S+)/.exec(prompt)?.[1];
  assert.ok(saved, "the preview names the saved file");
  assert.ok(
    saved.startsWith(join(temp, "hook_outputs", sessionId)) && saved.endsWith(".txt"),
    saved,
  );
  assert.equal(readFileSync(saved, "utf8"), LARGE.trim());
});
