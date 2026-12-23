import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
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
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));
const claudeFile = join(env.home, ".claude", "settings.json");

async function bash(command: string) {
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
}

test("D4: the same command configured for Claude and Codex runs once, as the Claude handler (oracle: decision D4, registry order claude before codex)", async () => {
  const shared = recorder.script("shared");
  claudeSettings(env, claudeFile, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: shared.command }] }],
  });
  writeCodexUserHooks(env, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: shared.command }] }],
  });
  await bash("true");
  const runs = shared.runs();
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.input?.hook_event_name, "PreToolUse");
  assert.equal(
    runs[0]?.input?.turn_id,
    undefined,
    "Claude payloads carry no turn_id; Codex's require it",
  );
  rmSync(join(env.codexHome, "hooks.json"));
});

test("PI-13: an Antigravity PreToolUse guard sees the command as rewritten by a Claude hook, and its deny stops the rewritten call (oracle: Pi tool_call mutations are visible to later handlers; rosetta gate composition, ARCHITECTURE section 3)", async () => {
  const original = join(env.repo, "original");
  const rewritten = join(env.repo, "rewritten");
  const rewrite = recorder.script("claude-rewrite", {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { command: `touch ${rewritten}` },
      },
    }),
  });
  const guard = recorder.script("antigravity-guard", {
    stdout: JSON.stringify({ decision: "deny", reason: "guarded" }),
  });
  claudeSettings(env, claudeFile, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: rewrite.command }] }],
  });
  env.write(
    join(env.home, ".gemini", "config", "hooks.json"),
    json({
      guard: {
        PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: guard.command }] }],
      },
    }),
  );
  await bash(`touch ${original}`);
  const seen = guard.runs();
  assert.equal(seen.length, 1);
  assert.ok(seen[0]?.raw.includes(rewritten), "the guard received the rewritten command");
  assert.ok(!seen[0]?.raw.includes(original));
  assert.equal(existsSync(rewritten), false);
  assert.equal(existsSync(original), false);
});

test("D4: an async Claude copy of a command does not replace a sync Codex copy, whose exit 2 still blocks (oracle: decision D4, a dropped copy never weakens a gate; CX-33 exit 2 with stderr blocks)", async () => {
  const target = join(env.repo, "guarded");
  const guard = recorder.script("shared-guard", { exit: 2, stderr: "guarded" });
  claudeSettings(env, claudeFile, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: guard.command, async: true }] }],
  });
  writeCodexUserHooks(env, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: guard.command }] }],
  });
  await bash(`touch ${target}`);
  assert.equal(existsSync(target), false, "the Codex copy blocked the call");
  rmSync(join(env.codexHome, "hooks.json"));
  rmSync(claudeFile);
});

test("X-17@claude: the same command in user and project Claude settings runs once (oracle: Claude hooks docs, identical handlers are deduplicated)", async () => {
  const shared = recorder.script("claude-twice");
  const group = { PreToolUse: [{ matcher: "Bash", hooks: [{ command: shared.command }] }] };
  claudeSettings(env, claudeFile, group);
  claudeSettings(env, join(env.repo, ".claude", "settings.json"), group);
  await bash("true");
  assert.equal(shared.runs().length, 1);
  rmSync(claudeFile);
  rmSync(join(env.repo, ".claude", "settings.json"));
});

test("X-17@codex: the same command registered twice for Codex runs twice (oracle: Codex hooks docs, every matching handler runs)", async () => {
  const shared = recorder.script("codex-twice");
  writeCodexUserHooks(env, {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ command: shared.command }] },
      { matcher: "Bash", hooks: [{ command: shared.command }] },
    ],
  });
  await bash("true");
  assert.equal(shared.runs().length, 2);
  rmSync(join(env.codexHome, "hooks.json"));
});
