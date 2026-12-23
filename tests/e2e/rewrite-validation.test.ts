import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("PI-13 X-32@pi: a hook rewrite that fails the Pi tool's schema blocks the call; neither the rewrite nor the original call runs (oracle: Pi tool_call does not re-validate mutations; rosetta validates before applying)", async () => {
  const executed: unknown[] = [];
  const stampTool: ExtensionFactory = (pi) => {
    pi.registerTool({
      name: "stamp",
      label: "Stamp",
      description: "Stamp a label",
      parameters: Type.Object({ label: Type.String() }),
      async execute(_id, params) {
        executed.push(params);
        return { content: [{ type: "text", text: "stamped" }], details: {} };
      },
    });
  };
  const hook = recorder.script("bad-rewrite", {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { label: 42 },
      },
    }),
  });
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "stamp", hooks: [{ command: hook.command }] }],
  });

  const session = await startSession({
    env,
    extensions: [stampTool],
    tools: ["read", "bash", "edit", "write", "stamp"],
    responses: [toolTurn("stamp", { label: "ok" }), reply("done")],
  });
  await session.prompt("stamp it");
  await session.end();

  assert.equal(hook.runs().length, 1);
  assert.deepEqual(executed, [], "the tool never executed");
  const delivered = session.observed.requests.at(-1)?.filter((m) => m.role === "toolResult");
  assert.equal(delivered?.length, 1, "the model received one error result with a reason");
  assert.match(delivered?.[0]?.text ?? "", /schema/);
});
