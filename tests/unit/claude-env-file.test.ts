import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("CC-44: the folder holding CLAUDE_ENV_FILE does not outlive the Pi process (reason: rosetta creates it under the shared temp directory, which Claude Code does not use)", () => {
  const harnessModule = pathToFileURL(join(process.cwd(), "tests", "support", "harness.ts")).href;
  const script = `
    const { loadHarness } = await import(${JSON.stringify(harnessModule)});
    const claude = await loadHarness("claude");
    const session = { id: "exit-check", file: undefined, cwd: process.cwd(), launchCwd: process.cwd(), startReason: "startup", mode: "print", hasUI: false };
    const data = { moment: "session_start", session, model: undefined, contextWindow: undefined, prompt: undefined, turn: undefined };
    console.log(claude.hooks.env({ nativeEvent: "SessionStart" }, data).set.CLAUDE_ENV_FILE);
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  assert.equal(run.status, 0, run.stderr);
  const file = run.stdout.trim();
  assert.ok(file.length > 0, "precondition: the child set CLAUDE_ENV_FILE");
  assert.equal(existsSync(file), false, `${file} was left behind`);
});
