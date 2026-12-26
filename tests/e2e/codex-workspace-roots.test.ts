import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { type HookRun, Recorder } from "../support/recorder.ts";
import { codexSchema, schemaErrors } from "../support/schemas.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

const OPTED_IN = ["PreToolUse", "PostToolUse", "Stop", "UserPromptSubmit"];
const scripts = Object.fromEntries(
  OPTED_IN.map((event) => [event, recorder.script(`roots-${event}`)]),
);
const plain = recorder.script("plain-PreToolUse");
const runs: Record<string, HookRun[]> = {};

before(async () => {
  const optedIn = (event: string) => ({
    command: scripts[event]?.command ?? "",
    includeWorkspaceRoots: true,
  });
  writeCodexUserHooks(env, {
    PreToolUse: [{ matcher: "*", hooks: [optedIn("PreToolUse"), { command: plain.command }] }],
    PostToolUse: [{ matcher: "*", hooks: [optedIn("PostToolUse")] }],
    Stop: [{ hooks: [optedIn("Stop")] }],
    UserPromptSubmit: [{ hooks: [optedIn("UserPromptSubmit")] }],
  });
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: "echo hi" }), reply("done")],
  });
  await session.prompt("say hi");
  await session.end();
  for (const event of OPTED_IN) runs[event] = scripts[event]?.runs() ?? [];
  runs.plain = plain.runs();
});

test("X-13@codex: a handler with includeWorkspaceRoots gets workspace_roots, an array holding the working directory, on PreToolUse, PostToolUse and Stop only (oracle: codex-rs/protocol/src/hooks.rs:171-172; codex-rs/hooks/src/engine/mod.rs:190-209; codex-rs/core/src/config/mod.rs:555-573 workspace roots start with cwd; codex-rs/hooks/schema/generated/*.command.input.schema.json)", () => {
  for (const [event, list] of Object.entries(runs))
    assert.ok(list.length > 0, `precondition: the ${event} handler ran`);
  for (const event of ["PreToolUse", "PostToolUse", "Stop"])
    for (const run of runs[event] ?? []) {
      assert.deepEqual(run.input?.workspace_roots, [env.repo], `${event}\n${run.raw}`);
      const validate = codexSchema(event, "input");
      assert.ok(validate(run.input), `${event}: ${schemaErrors(validate)}`);
    }
  for (const run of runs.UserPromptSubmit ?? [])
    assert.equal(Object.hasOwn(run.input ?? {}, "workspace_roots"), false, "UserPromptSubmit");
  for (const run of runs.plain ?? [])
    assert.equal(
      Object.hasOwn(run.input ?? {}, "workspace_roots"),
      false,
      "a handler without includeWorkspaceRoots keeps the legacy payload",
    );
});
