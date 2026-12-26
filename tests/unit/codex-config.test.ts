import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Harness } from "../../src/harnesses/types.ts";
import { codexHookHash, codexHookKey, writeCodexHooksFile } from "../support/codex.ts";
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
  test("CX-8: hooks are on by default (control) (oracle: codex-rs/features/src/lib.rs:1735, default_enabled true)", async () => {
    assert.deepEqual(await discovered({}), [USER]);
  });

  test("CX-8: a dotted features.hooks = false turns hooks off (oracle: codex-rs/features/src/lib.rs:1735 key hooks; hooks/src/engine/mod.rs:392)", async () => {
    assert.deepEqual(await discovered({ userConfig: "features.hooks = false\n" }), []);
  });

  test("CX-8: the legacy codex_hooks key is an alias (oracle: codex-rs/features/src/legacy.rs:49)", async () => {
    assert.deepEqual(await discovered({ userConfig: "[features]\ncodex_hooks = false\n" }), []);
  });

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

  test("CX-28: project .codex hooks load only when Codex trusts the project (oracle: codex-rs/config/src/loader/mod.rs:1169 decision_for_dir)", async () => {
    assert.deepEqual(await discovered({ projectHooks: true, projectTrust: "trusted" }), [
      PROJECT,
      USER,
    ]);
  });

  test("CX-28: an untrusted project contributes no hooks while user hooks still load (oracle: Codex hooks docs, Where Codex looks for hooks; codex-rs/config/src/loader/mod.rs:1188-1205, no decision is not trusted)", async () => {
    assert.deepEqual(await discovered({ projectHooks: true, projectTrust: "untrusted" }), [USER]);
    assert.deepEqual(await discovered({ projectHooks: true }), [USER]);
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

  test("CX-7: a layer with hooks in both hooks.json and config.toml [hooks] loads both and warns with Codex's message, and a config.toml whose [hooks] holds only state does not warn (oracle: codex-rs/hooks/src/engine/discovery.rs:199-209; protocol/src/hooks.rs:44-74 is_empty)", async () => {
    const env: TestEnv = createTestEnv();
    try {
      const codex: Harness = await loadHarness("codex");
      const json = join(env.codexHome, "hooks.json");
      const config = join(env.codexHome, "config.toml");
      const state = writeCodexHooksFile(env, json, {
        PreToolUse: [{ hooks: [{ command: USER }] }],
      });
      const warning = `loading hooks from both ${json} and ${config}; prefer a single representation for this layer`;
      const warnings = () =>
        codex.hooks
          .discover(discoveryContext(env))
          .diagnostics.filter((d) => d.message === warning);
      env.write(config, state);
      assert.deepEqual(warnings(), [], "control: [hooks.state] alone is no TOML hook source");
      const toml = { command: "/bin/true toml-hook" };
      const tomlKey = codexHookKey(config, "PreToolUse", 0, 0);
      env.write(
        config,
        [
          "[[hooks.PreToolUse]]",
          "[[hooks.PreToolUse.hooks]]",
          'type = "command"',
          `command = ${JSON.stringify(toml.command)}`,
          "",
          state,
          `[hooks.state.${JSON.stringify(tomlKey)}]`,
          `trusted_hash = ${JSON.stringify(codexHookHash("PreToolUse", undefined, toml))}`,
          "",
        ].join("\n"),
      );
      const found = codex.hooks.discover(discoveryContext(env));
      assert.deepEqual(found.handlers.map((h) => h.command).sort(), [toml.command, USER].sort());
      assert.equal(warnings().length, 1);
    } finally {
      env.dispose();
    }
  });
});
