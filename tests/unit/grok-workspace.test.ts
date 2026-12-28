import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Harness } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import { discoveryContext, eventData, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const projectHook = (dir: string, command: string) =>
  env.write(
    join(dir, ".grok", "hooks", "guard.json"),
    json({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] } }),
  );

describe("Grok workspace", () => {
  let grok: Harness;
  before(async () => {
    grok = await loadHarness("grok");
  });

  test("X-1@grok GK-2: when core.worktree moves the work tree away from the folder holding .git, Grok reads project rules from the working directory only (oracle: Grok 2.0.30 user guide, Auto-Loading Behavior, 'when a `core.worktree` setting moves the work tree away from the folder that holds its `.git`')", () => {
    const rulesIn = (name: string, moved: boolean) => {
      const repo = env.makeRepo(name);
      env.write(join(repo, "AGENTS.md"), "root rule\n");
      const cwd = join(repo, "pkg");
      env.write(join(cwd, "AGENTS.md"), "package rule\n");
      if (moved) appendFileSync(join(repo, ".git", "config"), `[core]\n\tworktree = ${env.root}\n`);
      return grok.rules(discoveryContext(env, { cwd })).items.map((item) => item.body);
    };
    assert.deepEqual(rulesIn("in-place", false), ["root rule", "package rule"], "control");
    assert.deepEqual(rulesIn("moved", true), ["package rule"]);
  });

  test("X-1@grok GK-6: a repository git cannot open loads no Grok project hooks, and the error is reported (oracle: Grok 2.0.30 user guide, Hook Locations, 'A repository git can't open, such as one a `safe.directory` check refuses, loads no project hooks. Grok reports the error.')", () => {
    const healthy = env.makeRepo("healthy");
    projectHook(healthy, "/bin/true healthy");
    const control = grok.hooks.discover(discoveryContext(env, { cwd: healthy }));
    assert.deepEqual(
      control.handlers.map((handler) => handler.command),
      ["/bin/true healthy"],
      "control: an openable repository loads its project hooks",
    );
    const broken = join(env.root, "broken");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, ".git"), "gitdir: ./missing\n");
    projectHook(broken, "/bin/true broken");
    const found = grok.hooks.discover(discoveryContext(env, { cwd: broken }));
    assert.deepEqual(found.handlers, []);
    assert.ok(
      found.diagnostics.some((item) => /git cannot open/.test(item.message)),
      JSON.stringify(found.diagnostics),
    );
  });

  test("GK-27: on Windows a Grok hook's bare name also tries each PATHEXT extension, a .ps1 runs with -File under PowerShell with -ExecutionPolicy Bypass, a .cmd starts through cmd, and another script fails with a message instead of running (oracle: Grok 2.0.30 user guide, Key Fields, command, 'On Windows, a `.ps1` path or bare name runs with `-File` under the detected PowerShell.', 'Windows starts an `.exe`, `.cmd`, `.bat` or `.com` path or bare name itself.' and 'Grok starts every hook's PowerShell with `-ExecutionPolicy Bypass`')", () => {
    const hooks = join(env.home, "win", "hooks");
    const bin = join(env.home, "win", "bin");
    env.write(join(env.grokHome, "hooks", "guard.CMD"), "@exit /b 2\r\n");
    env.write(join(hooks, "check.ps1"), "exit 2\r\n");
    env.write(join(hooks, "lint.py"), "print('hi')\n");
    env.write(join(bin, "pwsh.exe"), "");
    const file = env.write(
      join(env.grokHome, "hooks", "windows.json"),
      json({
        hooks: {
          PreToolUse: [
            { hooks: [{ type: "command", command: "guard" }] },
            { hooks: [{ type: "command", command: join(hooks, "check.ps1") }] },
            { hooks: [{ type: "command", command: join(hooks, "lint.py") }] },
            { hooks: [{ type: "command", command: join(hooks, "lint.py"), failClosed: true }] },
          ],
        },
      }),
    );
    const ctx = discoveryContext(env, {
      cwd: env.repo,
      platform: "win32",
      env: { PATH: bin, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    });
    const found = grok.hooks.discover(ctx);
    const plan = (command: string, failClosed = false) => {
      const handler = found.handlers.find(
        (item) => item.command === command && item.failClosed === failClosed,
      );
      assert.ok(handler, `precondition: ${command} discovered`);
      return { handler, spawn: grok.hooks.spawn(handler, eventData(env), {}) };
    };
    assert.deepEqual(plan("guard").spawn, {
      kind: "exec",
      file: "cmd.exe",
      args: ["/d", "/c", join(env.grokHome, "hooks", "guard.CMD")],
    });
    assert.deepEqual(plan(join(hooks, "check.ps1")).spawn, {
      kind: "exec",
      file: join(bin, "pwsh.exe"),
      args: ["-ExecutionPolicy", "Bypass", "-File", join(hooks, "check.ps1")],
    });
    assert.ok(
      found.diagnostics.some(
        (item) => item.path === file && /Windows cannot start/.test(item.message),
      ),
      "a script Windows cannot start is reported",
    );
    assert.match(plan(join(hooks, "lint.py"), true).handler.unsupported ?? "", /cannot start/);
  });

  test("GK-3: Grok's bundled skills load from $GROK_HOME/bundled/skills after the user and [skills] paths roots (oracle: Grok 2.0.30 user guide, Bundled and Plugin Skills, 'Bundled skills are cached under `~/.grok/bundled/skills/`', and Skill Locations, 'then the bundled skills')", () => {
    const user = join(env.grokHome, "skills");
    const bundled = join(env.grokHome, "bundled", "skills");
    env.write(join(user, "mine", "SKILL.md"), "---\nname: mine\ndescription: d\n---\n");
    env.write(join(bundled, "imagine", "SKILL.md"), "---\nname: imagine\ndescription: d\n---\n");
    const roots = grok.skills(discoveryContext(env)).items.map((item) => item.path);
    assert.ok(roots.includes(user), "control: the user root is listed");
    assert.equal(roots.at(-1), bundled);
  });
});
