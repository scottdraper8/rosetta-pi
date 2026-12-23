import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv, json } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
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

test("CC-14: disableAllHooks takes the value after settings precedence, project local over shared project (oracle: Claude hooks docs, Disable or remove hooks)", async () => {
  const off = env.makeRepo("local-disables");
  const offHook = recorder.script("claude-local-disables");
  claudeSettings(
    env,
    join(off, ".claude", "settings.json"),
    { PreToolUse: [{ matcher: "Bash", hooks: [{ command: offHook.command }] }] },
    { disableAllHooks: false },
  );
  env.write(join(off, ".claude", "settings.local.json"), json({ disableAllHooks: true }));
  await runBash(off);
  assert.equal(offHook.runs().length, 0);

  const on = env.makeRepo("local-enables");
  const onHook = recorder.script("claude-local-enables");
  claudeSettings(
    env,
    join(on, ".claude", "settings.json"),
    { PreToolUse: [{ matcher: "Bash", hooks: [{ command: onHook.command }] }] },
    { disableAllHooks: true },
  );
  env.write(join(on, ".claude", "settings.local.json"), json({ disableAllHooks: false }));
  await runBash(on);
  assert.equal(onHook.runs().length, 1, "local false overrides project true");
});
