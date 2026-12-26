import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
const recorder = new Recorder(join(env.root, "hooks"));

function projectHook(repo: string) {
  const hook = recorder.script(`guard-${repo.split("/").at(-1)}`);
  claudeSettings(env, join(repo, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: hook.command }] }],
  });
  return hook;
}

async function runBash(repo: string, confirm?: boolean) {
  const session = await startSession({
    env,
    cwd: repo,
    ...(confirm === undefined ? {} : { confirm }),
    responses: [toolTurn("bash", { command: "true" }), reply("done")],
  });
  await session.prompt("run it");
  await session.end();
  return session;
}

const hook = projectHook(env.repo);
const userHook = recorder.script("user-control");
claudeSettings(env, join(env.home, ".claude", "settings.json"), {
  PreToolUse: [{ matcher: "Bash", hooks: [{ command: userHook.command }] }],
});

test("X-11@pi PI-32: a project hook does not run on Pi's automatic trust alone (oracle: Pi trusts folders without its own protected files; reason: rosetta does not consult Pi's automatic trust)", async () => {
  const session = await runBash(env.repo);
  assert.equal(
    session.observed.projectTrusted,
    true,
    "precondition: Pi reports the folder trusted",
  );
  assert.equal(userHook.runs().length, 1, "control: a user hook, which needs no trust, ran");
  assert.equal(hook.runs().length, 0);
});

test("X-11@pi: a saved Pi decision of true admits project hooks, false withholds them again (oracle: X-11@pi, a saved Pi decision overrides automatic trust; reason: rosetta takes Pi's saved decision first)", async () => {
  saveTrust(env, env.repo, true);
  await runBash(env.repo);
  const admitted = hook.runs().length;
  assert.ok(admitted > 0, "project hook ran after ProjectTrustStore.set(cwd, true)");

  saveTrust(env, env.repo, false);
  await runBash(env.repo);
  assert.equal(
    hook.runs().length,
    admitted,
    "no further run after ProjectTrustStore.set(cwd, false)",
  );
});

test("X-11@pi: with a UI and no decision, rosetta asks once and persists the answer for later sessions without a UI (reason: with a UI and no decision rosetta asks once and saves the answer per repository)", async () => {
  const repo = env.makeRepo("prompted");
  const promptedHook = projectHook(repo);

  const first = await runBash(repo, true);
  assert.equal(first.confirms.length, 1, "asked once");
  assert.ok(promptedHook.runs().length > 0, "ran after the user agreed");

  const before = promptedHook.runs().length;
  await runBash(repo);
  assert.ok(promptedHook.runs().length > before, "the stored answer applies without a UI");
});
