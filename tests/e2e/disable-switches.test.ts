import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
const recorder = new Recorder(join(env.root, "hooks"));

async function runBash(cwd: string) {
  saveTrust(env, cwd, true);
  const session = await startSession({
    env,
    cwd,
    responses: [toolTurn("bash", { command: "true" }), reply("done")],
  });
  await session.prompt("run it");
  await session.end();
}

test("CX-26 X-11@codex: a Codex hook runs only with a matching trusted_hash and not when [hooks.state] sets enabled = false, even in a trusted folder (oracle: codex-rs/hooks/src/engine/discovery.rs:998)", async () => {
  const trusted = recorder.script("codex-trusted");
  const disabled = recorder.script("codex-disabled");
  const untrusted = recorder.script("codex-untrusted");
  writeCodexUserHooks(
    env,
    {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            { command: trusted.command },
            { command: disabled.command },
            { command: untrusted.command },
          ],
        },
      ],
    },
    (_event, _group, handler) =>
      handler === 1 ? { enabled: false } : handler === 2 ? { trusted: false } : {},
  );
  await runBash(env.repo);
  assert.equal(trusted.runs().length, 1, "control: the trusted, enabled hook ran");
  assert.equal(disabled.runs().length, 0);
  assert.equal(untrusted.runs().length, 0);
});
