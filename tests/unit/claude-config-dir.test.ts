import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv, json } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

test("CC-1: CLAUDE_CONFIG_DIR from a managed settings env block applies over the process environment, the last managed drop-in in alphabetical order wins, and the user settings env block is not read (oracle: Claude env-vars docs, Set variables in settings files; managed-settings docs, managed-settings.d merge order)", async () => {
  const claude = await loadHarness("claude");
  const systemRoot = join(env.root, "system");
  const managed = join(systemRoot, "Library", "Application Support", "ClaudeCode");
  const fromShell = join(env.root, "shell-config");
  const fromManaged = join(env.root, "managed-config");
  const fromDropIn = join(env.root, "drop-in-config");
  env.write(
    join(env.home, ".claude", "settings.json"),
    json({ env: { CLAUDE_CONFIG_DIR: "/user" } }),
  );
  const ctx = (vars: Record<string, string>) =>
    discoveryContext(env, { platform: "darwin", systemRoot, env: { ...process.env, ...vars } });

  assert.equal(
    claude.home(ctx({})).path,
    join(env.home, ".claude"),
    "user settings env is not read",
  );
  assert.equal(
    claude.home(ctx({ CLAUDE_CONFIG_DIR: fromShell })).path,
    fromShell,
    "control: shell",
  );

  env.write(
    join(managed, "managed-settings.json"),
    json({ env: { CLAUDE_CONFIG_DIR: fromManaged } }),
  );
  assert.equal(claude.home(ctx({ CLAUDE_CONFIG_DIR: fromShell })).path, fromManaged);

  env.write(join(managed, "managed-settings.d", "10-a.json"), json({ env: { OTHER: "1" } }));
  env.write(
    join(managed, "managed-settings.d", "20-b.json"),
    json({ env: { CLAUDE_CONFIG_DIR: fromDropIn } }),
  );
  assert.equal(claude.home(ctx({})).path, fromDropIn);

  env.write(
    join(fromDropIn, "settings.json"),
    json({
      hooks: { Stop: [{ hooks: [{ type: "command", command: "/bin/true managed-home" }] }] },
    }),
  );
  const found = claude.hooks.discover({ ...ctx({}), interactive: false });
  assert.ok(
    found.handlers.some((handler) => handler.command === "/bin/true managed-home"),
    "user settings are read from the managed CLAUDE_CONFIG_DIR",
  );
});
