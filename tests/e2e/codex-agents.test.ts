import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { launchAgent } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

test("CX-35 CX-37: pi-subagentura runs a Codex role file on its developer_instructions with its reasoning effort and, with features.shell_tool = false, only edit and write, while a project role waits for Codex's own trust (oracle: codex-rs/agent-roles/src/loader.rs:75-81; core/src/agent/role.rs:35-41, 90-96; config/src/state.rs:1104-1106)", async () => {
  env.write(
    join(env.codexHome, "agents", "reviewer.toml"),
    [
      'name = "reviewer"',
      'description = "Review a change"',
      'developer_instructions = "Report defects with file and line numbers."',
      'model = "faux-1"',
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
  const launch = await launchAgent(env, repo, "reviewer");
  assert.deepEqual(
    [...launch.listed.keys()],
    ["reviewer"],
    "the project role is not registered while Codex does not trust the project",
  );
  assert.equal(launch.isError, false, launch.text);
  assert.ok(launch.systemPrompt.includes("Report defects with file and line numbers."));
  assert.deepEqual(launch.tools, ["edit", "write"]);
  assert.equal(launch.reasoning, "high");
});
