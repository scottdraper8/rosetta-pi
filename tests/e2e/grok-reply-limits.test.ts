import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, grokHookFile, saveTrust } from "../support/files.ts";
import { shellQuote } from "../support/recorder.ts";
import { reply, startSession, toolResultTexts, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

const NINE_MIB = 9 * 1024 * 1024;

function hook(name: string, body: string): string {
  return env.write(
    join(env.root, "hooks", `${name}.sh`),
    `#!/bin/sh\ncat > /dev/null\n${body}\n`,
    0o755,
  );
}

async function bashBlockedBy(command: string) {
  grokHookFile(env, "limits", { PreToolUse: [{ matcher: "Bash", hooks: [{ command }] }] });
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: "echo ran" }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  return toolResultTexts(session.observed);
}

test("X-15@grok: a Grok PreToolUse reply longer than 8 MiB is still read when only white space follows, so its deny and reason apply (oracle: Grok 2.0.30 user guide, Reading a Hook's Reply, 'A reply longer than 8 MiB is still read when only white space follows.')", async () => {
  const script = hook(
    "deny-then-spaces",
    `printf '%s' '{"decision": "deny", "reason": "denied before the padding"}'\nhead -c ${NINE_MIB} /dev/zero | tr '\\000' ' '`,
  );
  const results = await bashBlockedBy(script);
  assert.equal(results.length, 1, "precondition: the call reached a result");
  assert.match(results[0] ?? "", /denied before the padding/);
  assert.doesNotMatch(results[0] ?? "", /^ran/);
});

test("X-15@grok: a Grok PreToolUse reply cut at 8 MiB inside an unfinished JSON object is past the limit and denies the call (oracle: Grok 2.0.30 user guide, Reading a Hook's Reply, Read limits and Past a limit, 'The reason is `hook reply was not read: <limit>`.')", async () => {
  const script = hook(
    "unfinished",
    `printf '%s' '{"hookSpecificOutput": {"additionalContext": "'\nhead -c ${NINE_MIB} /dev/zero | tr '\\000' 'a'`,
  );
  const results = await bashBlockedBy(script);
  assert.match(results[0] ?? "", /hook reply was not read: longer than 8 MiB/);
});

test("GK-18 X-32@grok: a Grok PreToolUse hook sees a write over 128 KiB cut with toolInputTruncated true, and an updatedInput returning the cut content unchanged writes the whole file (oracle: Grok 2.0.30 user guide, Input, 'a cut string that `updatedInput` returns unchanged in its own place runs whole')", async () => {
  const seen = join(env.root, "echo-stdin.json");
  const echo = env.write(
    join(env.root, "hooks", "echo.mjs"),
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'const raw = readFileSync(0, "utf8");',
      `writeFileSync(${JSON.stringify(seen)}, raw);`,
      "const event = JSON.parse(raw);",
      "const updatedInput = { ...event.toolInput, file_path: 'copy.txt' };",
      "process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } }));",
      "",
    ].join("\n"),
  );
  grokHookFile(env, "limits", {
    PreToolUse: [{ matcher: "Write", hooks: [{ command: `node ${shellQuote(echo)}` }] }],
  });
  const content = "line of text\n".repeat(16 * 1024);
  const session = await startSession({
    env,
    responses: [toolTurn("write", { path: "notes.txt", content }), reply("done")],
  });
  await session.prompt("write it");
  await session.end();
  const event = JSON.parse(readFileSync(seen, "utf8")) as Record<string, unknown>;
  assert.equal(event.toolInputTruncated, true, "precondition: the hook saw a cut input");
  assert.ok(String((event.toolInput as Record<string, unknown>).content).endsWith(" [truncated]"));
  assert.equal(existsSync(join(env.repo, "notes.txt")), false, "the rewrite retargeted the write");
  assert.equal(readFileSync(join(env.repo, "copy.txt"), "utf8"), content);
});
