import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Harness } from "../../src/harnesses/types.ts";
import { writeCodexHooksFile } from "../support/codex.ts";
import { createTestEnv, type TestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const USER = "/bin/true user-hook";
const PROJECT = "/bin/true project-hook";

interface Layout {
  userConfig?: string;
  projectConfig?: string;
  projectTrust?: "trusted" | "untrusted";
  projectHooks?: boolean;
}

async function discovered(layout: Layout): Promise<string[]> {
  const env: TestEnv = createTestEnv();
  try {
    const codex: Harness = await loadHarness("codex");
    const state = [
      writeCodexHooksFile(env, join(env.codexHome, "hooks.json"), {
        PreToolUse: [{ hooks: [{ command: USER }] }],
      }),
    ];
    if (layout.projectHooks) {
      state.push(
        writeCodexHooksFile(env, join(env.repo, ".codex", "hooks.json"), {
          PreToolUse: [{ hooks: [{ command: PROJECT }] }],
        }),
      );
    }
    if (layout.projectConfig !== undefined) {
      env.write(join(env.repo, ".codex", "config.toml"), layout.projectConfig);
    }
    const trust = layout.projectTrust
      ? `[projects.${JSON.stringify(env.repo)}]\ntrust_level = "${layout.projectTrust}"\n`
      : "";
    env.write(
      join(env.codexHome, "config.toml"),
      `${layout.userConfig ?? ""}\n${trust}\n${state.join("\n")}`,
    );
    return codex.hooks
      .discover(discoveryContext(env))
      .handlers.map((h) => h.command)
      .sort();
  } finally {
    env.dispose();
  }
}

describe("Codex hook configuration layers", () => {
  test("CX-8 CX-28: a trusted project layer's features.hooks overrides the user layer, last wins (oracle: Codex merged config layers; codex-rs/config/src/loader/mod.rs)", async () => {
    assert.deepEqual(
      await discovered({
        userConfig: "features.hooks = false\n",
        projectConfig: "[features]\nhooks = true\n",
        projectTrust: "trusted",
      }),
      [USER],
    );
  });

  test("CX-28: an untrusted project layer's features.hooks is ignored (oracle: codex-rs/config/src/loader/mod.rs:1976, untrusted layers are disabled)", async () => {
    assert.deepEqual(
      await discovered({
        userConfig: "features.hooks = false\n",
        projectConfig: "[features]\nhooks = true\n",
        projectTrust: "untrusted",
      }),
      [],
    );
  });

  test("CX-7: a config.toml whose [hooks] holds only state is no second hook source, so Codex's both-representations warning does not appear (oracle: codex-rs/hooks/src/engine/discovery.rs:199-209; protocol/src/hooks.rs:44-74 is_empty)", async () => {
    const env: TestEnv = createTestEnv();
    try {
      const codex: Harness = await loadHarness("codex");
      const state = writeCodexHooksFile(env, join(env.codexHome, "hooks.json"), {
        PreToolUse: [{ hooks: [{ command: USER }] }],
      });
      env.write(join(env.codexHome, "config.toml"), state);
      const found = codex.hooks.discover(discoveryContext(env));
      assert.deepEqual(
        found.handlers.map((h) => h.command),
        [USER],
      );
      assert.deepEqual(
        found.diagnostics.filter((d) => d.message.startsWith("loading hooks from both")),
        [],
      );
    } finally {
      env.dispose();
    }
  });
});
