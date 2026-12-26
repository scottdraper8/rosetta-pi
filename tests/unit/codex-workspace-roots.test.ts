import assert from "node:assert/strict";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

test("X-13@codex: a trusted command handler with includeWorkspaceRoots is admitted with no diagnostic (oracle: codex-rs/protocol/src/hooks.rs:171-179 includeWorkspaceRoots is a supported command handler key)", async () => {
  const codex = await loadHarness("codex");
  const source = writeCodexUserHooks(env, {
    PreToolUse: [{ hooks: [{ command: "/bin/true roots", includeWorkspaceRoots: true }] }],
  });
  const found = codex.hooks.discover(discoveryContext(env));
  assert.deepEqual(
    found.handlers.map((handler) => handler.command),
    ["/bin/true roots"],
    "precondition: the handler's trusted hash matches",
  );
  assert.deepEqual(
    found.diagnostics.filter((diagnostic) => diagnostic.path === source),
    [],
  );
});
