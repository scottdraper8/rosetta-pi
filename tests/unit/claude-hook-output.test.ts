import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { EventData, Harness, HookHandler } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  eventData,
  execResult,
  handlersByCommand,
  loadHarness,
  piCall,
  toolCallData,
  viewsOf,
} from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

function handler(claude: Harness, command: string, platform: NodeJS.Platform): HookHandler {
  const found = handlersByCommand(claude, discoveryContext(env, { platform })).get(command);
  assert.ok(found, `precondition: ${command} discovered`);
  return found;
}

test("X-15@claude: plain SessionStart stdout over 10,000 characters is saved to a file in a private session folder and replaced by its path and the first 2,000 characters (oracle: Claude hooks docs, JSON output, Over the limit)", async () => {
  const claude = await loadHarness("claude");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    SessionStart: [{ hooks: [{ command: "/bin/true long-start" }] }],
  });
  const start = handler(claude, "/bin/true long-start", process.platform);
  const text = `head-marker${"y".repeat(12_000)}tail-marker`;
  const data = eventData(env, { moment: "session_start" });
  const outcome = claude.hooks.parse(
    start,
    binding(claude, "SessionStart"),
    data,
    undefined,
    execResult({ stdout: text }),
  );
  const [shown] = outcome.context;
  assert.ok(shown, "precondition: the stdout became context");
  assert.ok(shown.includes(text.slice(0, 2_000)));
  assert.ok(!shown.includes(text.slice(0, 2_001)), "the preview stops at 2,000 characters");
  assert.doesNotMatch(shown, /tail-marker/);
  const path = /\/\S+\.txt/.exec(shown)?.[0];
  assert.ok(path, "the replacement names the saved file");
  assert.equal(readFileSync(path, "utf8"), text, "the file holds the whole output");
  const short = claude.hooks.parse(
    start,
    binding(claude, "SessionStart"),
    data,
    undefined,
    execResult({ stdout: "short" }),
  );
  assert.deepEqual(
    short.context,
    ["SessionStart:startup hook success: short"],
    "control: output within the cap is kept whole",
  );
});

test("X-20@claude: on Windows without Git Bash a shell-form PreToolUse hook with onFailure unset blocks when it exits 1, while an exec-form one and one with onFailure continue do not (oracle: Claude hooks docs, Failed hooks on Windows without Git Bash)", async () => {
  const claude = await loadHarness("claude");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [
      {
        hooks: [
          { command: "/bin/true shell-form" },
          { command: "/bin/true", args: ["exec-form"] },
          { command: "/bin/true continue-form", onFailure: "continue" },
        ],
      },
    ],
  });
  const ctx = discoveryContext(env, {
    platform: "win32",
    env: { ...process.env, CLAUDE_CODE_GIT_BASH_PATH: join(env.root, "no-bash.exe") },
  });
  const found = handlersByCommand(claude, ctx);
  const call = piCall("bash", { command: "ls" });
  const [view] = viewsOf(claude, env, call);
  const shell = found.get("/bin/true shell-form");
  const exec = found.get("/bin/true exec-form");
  const continued = found.get("/bin/true continue-form");
  assert.ok(shell && exec && continued, "precondition: all three handlers discovered");
  assert.equal(shell.failClosed, true);
  const outcome = claude.hooks.parse(
    shell,
    binding(claude, "PreToolUse"),
    toolCallData(env, call),
    view,
    execResult({ exitCode: 1, stdout: '{"hookSpecificOutput":{"hookEventName":"PreToolUse"}}' }),
  );
  assert.match(outcome.failure ?? "", /Git Bash wasn't found, so only exit code 0 or 2 counts/);
  assert.equal(exec.failClosed, false, "exec form keeps failing open");
  assert.equal(continued.failClosed, false, "onFailure continue keeps failing open");
  const posix = handlersByCommand(claude, discoveryContext(env)).get("/bin/true shell-form");
  assert.equal(posix?.failClosed, false, "control: off Windows the same hook fails open");
});

test("X-21@claude: an async SessionStart hook whose text matches what the model last received from it is skipped, and delivered again when it changes or after compaction (oracle: Claude hooks docs, How async hooks execute, async SessionStart)", async () => {
  const claude = await loadHarness("claude");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    SessionStart: [{ hooks: [{ command: "/bin/true async-start", async: true }] }],
  });
  const start = handler(claude, "/bin/true async-start", process.platform);
  const base = eventData(env, { moment: "session_start" });
  const session = { ...base.session, id: "async-start-session", startReason: "resume" as const };
  const run = (stdout: string, moment: EventData["moment"] = "session_start") => {
    const fired = claude.hooks.bindings.find(
      (item) => item.nativeEvent === "SessionStart" && item.moment === moment,
    );
    assert.ok(fired, `precondition: SessionStart binds at ${moment}`);
    return claude.hooks.parse(
      start,
      fired,
      { ...base, moment, session },
      undefined,
      execResult({ stdout }),
    ).context;
  };
  const worded = (source: string, text: string) => `SessionStart:${source} hook success: ${text}`;
  assert.deepEqual(run("same text"), [worded("resume", "same text")]);
  assert.deepEqual(run("same text"), [], "repeated text is skipped");
  assert.deepEqual(run("new text"), [worded("resume", "new text")], "changed text is delivered");
  assert.deepEqual(
    run("new text", "compact_after"),
    [worded("compact", "new text")],
    "after compaction it is resent",
  );
});
