import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { startSession } from "../support/session.ts";
import { subagenturaDouble, subagenturaStore } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

test("CX-35 CX-37: in a Pi session a Codex role file is registered with pi-subagentura as its developer_instructions, an openai model, its reasoning effort and, with features.shell_tool = false, only edit and write, while a project role waits for Codex's own trust (oracle: codex-rs/agent-roles/src/loader.rs:75-81; core/src/agent/role.rs:35-41, 90-96; config/src/state.rs:1104-1106)", async () => {
  env.write(
    join(env.codexHome, "agents", "reviewer.toml"),
    [
      'name = "reviewer"',
      'description = "Review a change"',
      'developer_instructions = "Report defects with file and line numbers."',
      'model = "gpt-6.2-sol"',
      'model_reasoning_effort = "high"',
      "",
      "[features]",
      "shell_tool = false",
      "",
    ].join("\n"),
  );
  const repo = env.makeRepo("codex-agents");
  env.write(
    join(repo, ".codex", "agents", "local.toml"),
    'name = "local"\ndescription = "Local"\ndeveloper_instructions = "Stay local."\n',
  );
  saveTrust(env, repo, true);
  const store = subagenturaStore();
  const session = await startSession({ env, cwd: repo, extensions: [subagenturaDouble(store)] });
  await session.end();
  assert.deepEqual(
    store.requests.map((request) => request.name),
    ["reviewer"],
    "the project role is not registered while Codex does not trust the project",
  );
  assert.deepEqual(store.requests[0]?.definition, {
    description: "Review a change",
    systemPrompt: "Report defects with file and line numbers.",
    tools: ["edit", "write"],
    model: "openai/gpt-6.2-sol",
    thinkingLevel: "high",
  });
});
