import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("PI-13 X-32@pi: a hook rewrite that fails Pi's edit schema blocks the call; neither the rewrite nor the original edit runs (oracle: Pi tool_call does not re-validate mutations; rosetta validates before applying)", async () => {
  const file = env.write(join(env.repo, "notes.txt"), "alpha\n");
  const hook = recorder.script("bad-rewrite", {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { file_path: file, old_string: 42, new_string: "gamma" },
      },
    }),
  });
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "Edit", hooks: [{ command: hook.command }] }],
  });

  const session = await startSession({
    env,
    responses: [
      toolTurn("edit", { path: file, edits: [{ oldText: "alpha", newText: "beta" }] }),
      reply("done"),
    ],
  });
  await session.prompt("edit the file");
  await session.end();

  assert.equal(hook.runs().length, 1);
  assert.equal(readFileSync(file, "utf8"), "alpha\n", "file unchanged");
  assert.deepEqual(
    session.observed.toolResults.filter((result) => result.toolName === "edit"),
    [],
    "the edit tool never executed (Pi emits no tool_result for a blocked call)",
  );
  const delivered = session.observed.requests.at(-1)?.filter((m) => m.role === "toolResult");
  assert.equal(delivered?.length, 1, "the model received one error result with a reason");
  assert.notEqual(delivered?.[0]?.text.trim(), "");
});
