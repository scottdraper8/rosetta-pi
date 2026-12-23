import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import {
  claudeSettings,
  disableGrokClaudeCompat,
  grokHookFile,
  saveTrust,
} from "../support/files.ts";
import { reply, startSession, toolResultTexts, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

/** Runs one bash call that creates `name` and reports whether it ran and what the model was told. */
async function touch(name: string) {
  const target = join(env.repo, name);
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: `touch ${target}` }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  return { ran: existsSync(target), result: toolResultTexts(session.observed).join("\n") };
}

const claudeFile = join(env.home, ".claude", "settings.json");
const unreachable = "http://127.0.0.1:9/hook";

test('X-20@claude: an http PreToolUse hook rosetta cannot run blocks the call with onFailure "block" and lets it through without it (oracle: Claude hooks docs, Block the action when a hook fails)', async () => {
  claudeSettings(env, claudeFile, {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ type: "http", url: unreachable, onFailure: "block" }] },
    ],
  });
  const blocked = await touch("claude-blocked");
  assert.equal(blocked.ran, false);
  assert.match(blocked.result, /does not run http hooks/);

  claudeSettings(env, claudeFile, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "http", url: unreachable }] }],
  });
  assert.equal((await touch("claude-open")).ran, true, "a failed http hook is non-blocking");
  env.write(claudeFile, "{}");
});

test('X-20@codex X-24@codex: a trusted mcp_tool PreToolUse hook rosetta cannot run blocks the call with onFailure "block"; untrusted, Codex does not run it and the call goes through (oracle: codex-rs/hooks/src/engine/discovery.rs:693-858 and events/common.rs apply_failure_policy)', async () => {
  const hooks = {
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [
          {
            server: "scanner",
            tool: "check",
            input: { mode: "strict" },
            onFailure: "block" as const,
          },
        ],
      },
    ],
  };
  writeCodexUserHooks(env, hooks);
  const blocked = await touch("codex-blocked");
  assert.equal(blocked.ran, false);
  assert.match(blocked.result, /does not run mcp_tool hooks/);

  writeCodexUserHooks(env, hooks, () => ({ trusted: false }));
  assert.equal((await touch("codex-untrusted")).ran, true);
  writeCodexUserHooks(env, {});
});

test("GK-36: an http PreToolUse hook rosetta cannot run blocks the call with failClosed (oracle: Grok 1.0.116 user guide, Key Fields failClosed)", async () => {
  grokHookFile(env, "unsupported", {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ type: "http", url: unreachable, failClosed: true }] },
    ],
  });
  const blocked = await touch("grok-blocked");
  assert.equal(blocked.ran, false);
  assert.match(blocked.result, /does not run http hooks/);
});
