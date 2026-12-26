import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Harness } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const ORACLE =
  "oracle: agy 1.6.4 vcs.(*VcsCache).GetRepositoryForDir as decoded in AG-54 evidence and limits";

describe("Antigravity repository root", () => {
  let antigravity: Harness;
  before(async () => {
    antigravity = await loadHarness("antigravity");
  });

  function contextFiles(cwd: string): string[] {
    return antigravity
      .rules(discoveryContext(env, { cwd }))
      .items.filter((item) => item.scope === "project")
      .map((item) => item.path);
  }

  function context(dir: string): string {
    return env.write(join(dir, "AGENTS.md"), `context in ${dir}\n`);
  }

  function folder(...parts: string[]): string {
    const dir = join(...parts);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  test(`X-1@antigravity AG-54: a Mercurial .hg or repo-tool .repo folder marks the repository root (${ORACLE})`, () => {
    const hg = folder(env.root, "hg-checkout");
    env.write(join(hg, ".hg", "requires"), "store\n");
    const hgContext = context(hg);
    const repoTool = folder(env.root, "repo-checkout");
    env.write(join(repoTool, ".repo", "manifest.xml"), "<manifest/>\n");
    const repoContext = context(repoTool);
    assert.ok(contextFiles(folder(hg, "pkg")).includes(hgContext), ".hg");
    assert.ok(contextFiles(folder(repoTool, "pkg")).includes(repoContext), ".repo");
  });

  test(`X-1@antigravity AG-54: a .git folder without HEAD is no repository root, so the walk goes on to the repository above (${ORACLE})`, () => {
    const outer = env.makeRepo("head-outer");
    const outerContext = context(outer);
    const vendored = folder(outer, "vendor", "lib");
    mkdirSync(join(vendored, ".git"));
    const vendoredContext = context(vendored);
    const found = contextFiles(vendored);
    assert.ok(found.includes(vendoredContext), "control: the working directory's own file loads");
    assert.ok(found.includes(outerContext), "the root is the repository whose .git holds HEAD");
  });

  test(`X-1@antigravity AG-54: the walk stops after at most 20 parents, so a repository 21 levels up is not found while one 19 levels up is (${ORACLE})`, () => {
    const top = env.makeRepo("deep");
    const topContext = context(top);
    const levels = Array.from({ length: 21 }, (_, i) => `d${i + 1}`);
    const near = folder(top, ...levels.slice(0, 19));
    const far = folder(top, ...levels);
    assert.ok(contextFiles(near).includes(topContext), "control: 19 levels up");
    assert.equal(contextFiles(far).includes(topContext), false, "21 levels up");
  });

  test(`X-1@antigravity AG-54: the walk follows the working directory's lexical path, not the folder a symlink resolves to (${ORACLE})`, () => {
    const lexical = env.makeRepo("lexical-side");
    const lexicalContext = context(lexical);
    const resolved = env.makeRepo("resolved-side");
    const resolvedContext = context(resolved);
    const work = folder(resolved, "work");
    symlinkSync(work, join(lexical, "work"));
    const found = contextFiles(join(lexical, "work"));
    assert.ok(found.includes(lexicalContext), "the repository containing the symlink");
    assert.equal(found.includes(resolvedContext), false, "the repository the symlink points into");
  });

  test(`X-1@antigravity AG-54: when Pi reports the resolved working directory, a $PWD naming the same folder through a symlink is the path walked, as os.Getwd returns it (${ORACLE}; Go os.Getwd prefers $PWD when it names the current directory)`, () => {
    const lexical = env.makeRepo("pwd-lexical");
    const lexicalContext = context(lexical);
    const resolved = env.makeRepo("pwd-resolved");
    const resolvedContext = context(resolved);
    const work = folder(resolved, "work");
    symlinkSync(work, join(lexical, "work"));
    const files = (pwd: string | undefined) =>
      antigravity
        .rules(
          discoveryContext(env, { cwd: realpathSync(work), env: { ...process.env, PWD: pwd } }),
        )
        .items.filter((item) => item.scope === "project")
        .map((item) => item.path);
    assert.ok(
      files(undefined).includes(resolvedContext),
      "control: without $PWD the resolved path is walked",
    );
    const found = files(join(lexical, "work"));
    assert.ok(found.includes(lexicalContext), "the repository containing the symlink");
    assert.equal(found.includes(resolvedContext), false, "the repository the symlink points into");
    assert.ok(files(lexical).includes(resolvedContext), "a $PWD naming another folder is ignored");
  });
});
