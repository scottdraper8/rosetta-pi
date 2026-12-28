import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv, json } from "../support/env.ts";
import {
  claudeSettings,
  disableGrokClaudeCompat,
  grokHookFile,
  saveTrust,
} from "../support/files.ts";
import { type HookRun, Recorder } from "../support/recorder.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));
const launch = join(env.repo, "packages", "app");
mkdirSync(launch, { recursive: true });

const GROK_CREDENTIALS = {
  XAI_API_KEY: "xai-test-secret",
  GROK_AUTH_PATH: join(env.home, "grok-auth.json"),
  OTEL_EXPORTER_OTLP_HEADERS: "authorization=secret",
};
const GROK_RUNNER = ["GROK_HOOK_EVENT", "GROK_HOOK_NAME", "GROK_SESSION_ID", "GROK_WORKSPACE_ROOT"];

const claude = recorder.script("claude-env");
const codex = recorder.script("codex-env");
const grok = recorder.script("grok-env");
const antigravity = recorder.script("antigravity-env");
const antigravityDir = join(env.home, ".gemini", "config");

const runs: Record<string, HookRun> = {};

before(async () => {
  Object.assign(process.env, GROK_CREDENTIALS);
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    SessionStart: [{ hooks: [{ command: claude.command }] }],
  });
  writeCodexUserHooks(env, { SessionStart: [{ hooks: [{ command: codex.command }] }] });
  grokHookFile(env, "env", { SessionStart: [{ hooks: [{ command: grok.command }] }] });
  env.write(
    join(antigravityDir, "hooks.json"),
    json({ dump: { SessionStart: [{ type: "command", command: antigravity.command }] } }),
  );
  const session = await startSession({ env, cwd: launch, responses: [reply("hello")] });
  await session.prompt("hello");
  await session.end();
  for (const hook of [claude, codex, grok, antigravity]) {
    const [run] = hook.runs();
    assert.ok(run, `precondition: the ${hook.name} SessionStart hook ran`);
    runs[hook.name] = run;
  }
});

const run = (name: string): HookRun => runs[name] as HookRun;

test("CC-44: a Claude SessionStart hook gets CLAUDE_ENV_FILE naming an existing file in a folder only the user can enter (oracle: Claude hooks docs, SessionStart CLAUDE_ENV_FILE; reason: rosetta keeps it under the shared temp directory)", () => {
  const file = run("claude-env").env.CLAUDE_ENV_FILE;
  assert.ok(file, "precondition: CLAUDE_ENV_FILE is set");
  assert.ok(existsSync(file), "the file exists while Pi runs");
  const folder = lstatSync(dirname(file));
  assert.notEqual(dirname(file), tmpdir(), "not loose in the temp directory");
  assert.ok(folder.isDirectory(), "its folder is a real folder, not a link");
  assert.equal(folder.mode & 0o777, 0o700);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
});

test("X-16@claude CC-44: Claude hooks get CLAUDE_PROJECT_DIR = the launch directory, not the repository root (oracle: Claude hooks docs, Reference scripts by path)", () => {
  assert.equal(run("claude-env").env.CLAUDE_PROJECT_DIR, launch);
});

test("CX-21: Codex hooks run in the session cwd with the Pi process environment and no CLAUDE_PROJECT_DIR (oracle: codex-rs/hooks/src/engine/command_runner.rs:290, registry.rs:110)", () => {
  const codexRun = run("codex-env");
  assert.equal(codexRun.cwd, launch);
  assert.equal(codexRun.env.CLAUDE_PROJECT_DIR, undefined);
  assert.equal(codexRun.env.XAI_API_KEY, GROK_CREDENTIALS.XAI_API_KEY, "inherited unchanged");
});

test("AG-44 AG-35 X-16@antigravity: Antigravity hooks get ANTIGRAVITY_CONVERSATION_ID, no CLAUDE_PROJECT_DIR, and run in the directory holding hooks.json (oracle: agy 1.6.4 jsonhook.runCommandHook and embedded hooks reference)", () => {
  const agRun = run("antigravity-env");
  assert.ok(agRun.env.ANTIGRAVITY_CONVERSATION_ID);
  assert.equal(agRun.env.CLAUDE_PROJECT_DIR, undefined);
  assert.equal(agRun.cwd, antigravityDir);
});

test("GK-8 GK-25 GK-26: Grok hooks get the runner variables, run in the workspace root, and do not inherit Grok's credentials (oracle: Grok 2.0.30 user guide, Environment Variables, 'A hook's environment holds none of Grok's own credentials, such as `XAI_API_KEY`, `GROK_AUTH_PATH` and `OTEL_EXPORTER_OTLP_HEADERS`.', and Quick Start; grok 2.0.30 capture hook-cwd, runner variables and cwd <project> for a launch in <project>/pkg/inner)", () => {
  const grokRun = run("grok-env");
  assert.equal(grokRun.env.GROK_HOOK_EVENT, "session_start");
  assert.ok(grokRun.env.GROK_HOOK_NAME);
  assert.ok(grokRun.env.GROK_SESSION_ID);
  assert.equal(grokRun.env.GROK_WORKSPACE_ROOT, env.repo);
  assert.equal(grokRun.env.CLAUDE_PROJECT_DIR, env.repo);
  assert.equal(grokRun.cwd, env.repo);
  for (const name of Object.keys(GROK_CREDENTIALS))
    assert.equal(grokRun.env[name], undefined, name);
});

test("CX-21 X-16@claude AG-44 GK-26: no harness's hook receives another harness's runner variables (oracle: each harness's evidence; reason: rosetta gives each hook only its own harness's variables)", () => {
  for (const name of ["claude-env", "codex-env", "antigravity-env"]) {
    for (const variable of GROK_RUNNER)
      assert.equal(run(name).env[variable], undefined, `${name} ${variable}`);
  }
  for (const name of ["claude-env", "codex-env", "grok-env"]) {
    assert.equal(run(name).env.ANTIGRAVITY_CONVERSATION_ID, undefined, name);
  }
});
