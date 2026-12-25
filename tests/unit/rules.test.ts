import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Harness, RuleSource } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

function triggerOf(rule: RuleSource | undefined): string | undefined {
  return rule?.trigger.kind;
}

function matches(rule: RuleSource | undefined, path: string): boolean {
  assert.ok(rule, "precondition: rule discovered");
  assert.equal(rule.trigger.kind, "glob");
  return rule.trigger.kind === "glob" && rule.trigger.matches(path);
}

describe("Antigravity rule frontmatter and globs", () => {
  const dir = join(env.home, ".gemini", "config", "rules");
  const rules = new Map<string, RuleSource>();
  let diagnostics: string;

  before(async () => {
    const antigravity: Harness = await loadHarness("antigravity");
    const files: Record<string, string> = {
      "always.md": "---\ntrigger: always_on\n---\nalways body\n",
      "trimmed.md": "---\ntrigger: '  always_on  '\n---\nbody\n",
      "decision.md": "---\ntrigger: model_decision\ndescription: when relevant\n---\nbody\n",
      "manual.md": "---\ntrigger: manual\n---\nbody\n",
      "hyphen.md": "---\ntrigger: Always-On\n---\nbody\n",
      "upper.md": "---\ntrigger: ALWAYS_ON\n---\nbody\n",
      "camel.md": "---\ntrigger: alwaysOn\n---\nbody\n",
      "none.md": "no frontmatter\n",
      "globs.md": '---\ntrigger: glob\nglobs: "*.py, *_test.py"\nglob: "*.md"\n---\nbody\n',
      "glob-fallback.md": '---\ntrigger: glob\nglobs: ""\nglob: "*.md"\n---\nbody\n',
      "list.md": "---\ntrigger: glob\nglobs:\n  - '*.py'\n---\nbody\n",
      "relative.md": '---\ntrigger: glob\nglobs: "src/**/*.ts, **/lib/**/*.ts"\n---\nbody\n',
      "braces.md": '---\ntrigger: glob\nglobs: "*.{ts,tsx}"\n---\nbody\n',
      "summary.md": "---\ntrigger: always_on\nsummary: from summary\n---\nbody\n",
      "block.md":
        "---\ntrigger: model_decision\ndescription: |\n  first line\n  second line\n---\nbody\n",
    };
    for (const [name, text] of Object.entries(files)) env.write(join(dir, name), text);
    const found = antigravity.rules(discoveryContext(env));
    for (const rule of found.items) {
      if (rule.path.startsWith(dir)) rules.set(basename(rule.path), rule);
    }
    diagnostics = JSON.stringify(found.diagnostics);
  });

  test("AG-6: triggers always_on, model_decision and manual are read exactly after trimming (oracle: agy 1.6.4 parseRuleFile; Antigravity rules docs)", () => {
    assert.equal(triggerOf(rules.get("always.md")), "always");
    assert.equal(triggerOf(rules.get("trimmed.md")), "always");
    assert.equal(triggerOf(rules.get("decision.md")), "model_decision");
    assert.equal(triggerOf(rules.get("manual.md")), "manual");
  });

  test("AG-6: a rule with a differently spelled trigger or no frontmatter is discarded (oracle: Antigravity rules docs, Missing frontmatter or invalid trigger)", () => {
    for (const name of ["hyphen.md", "upper.md", "camel.md", "none.md"]) {
      assert.equal(rules.has(name), false, name);
    }
  });

  test("AG-7: globs wins over glob when non-empty, and glob is used when globs is empty (oracle: agy 1.6.4 RuleFrontmatter, globStringToGlobList)", () => {
    const globs = rules.get("globs.md");
    assert.equal(matches(globs, join(env.repo, "a.py")), true);
    assert.equal(matches(globs, join(env.repo, "a_test.py")), true);
    assert.equal(matches(globs, join(env.repo, "a.md")), false);
    assert.equal(matches(rules.get("glob-fallback.md"), join(env.repo, "a.md")), true);
  });

  test("AG-7: a YAML list in globs fails frontmatter decoding: the rule is not loaded and is reported (oracle: agy 1.6.4 globs is a Go string; failed to parse frontmatter yaml)", () => {
    assert.equal(rules.has("list.md"), false);
    assert.ok(diagnostics.includes("list.md"), diagnostics);
  });

  test("X-4@antigravity: globs match absolute paths and file names, so a workspace-relative pattern needs **/ and braces are not expanded (oracle: agy 1.6.4 embedded rule-migration skill)", () => {
    const relative = rules.get("relative.md");
    assert.equal(matches(relative, join(env.repo, "src", "a", "x.ts")), false);
    assert.equal(matches(relative, join(env.repo, "pkg", "lib", "x.ts")), true);
    assert.equal(matches(rules.get("braces.md"), join(env.repo, "x.ts")), false);
    assert.equal(matches(rules.get("globs.md"), join(env.repo, "deep", "dir", "a.py")), true);
  });

  test("AG-8 X-3@antigravity: a rule's description comes from description, as YAML (block scalars included), never from summary (oracle: agy 1.6.4 RuleFrontmatter yaml tags, yaml.v3)", () => {
    assert.equal(rules.get("decision.md")?.description, "when relevant");
    assert.equal(rules.get("summary.md")?.description, undefined);
    const block = rules.get("block.md")?.description ?? "";
    assert.ok(block.includes("first line") && block.includes("second line"), block);
  });
});

describe("Antigravity global context files that resolve to workspace rules", () => {
  let antigravity: Harness;
  before(async () => {
    antigravity = await loadHarness("antigravity");
  });

  function scenario(name: string, build: (home: string, repo: string) => string) {
    const home = join(env.root, `home-${name}`);
    const repo = env.makeRepo(`repo-${name}`);
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    const target = build(home, repo);
    const items = antigravity.rules(discoveryContext(env, { cwd: repo, homeDir: home })).items;
    return items
      .filter((item) => realpathSync(item.path) === realpathSync(target))
      .map((item) => item.scope);
  }

  test("AG-54: a global AGENTS.md or GEMINI.md that resolves to an always-on workspace rule is skipped, and the workspace copy loads (oracle: agy 1.6.4 customizations.readGlobalRules and globalRuleSkipKeys)", () => {
    const linked = scenario("linked", (home, repo) => {
      const target = env.write(join(repo, "AGENTS.md"), "workspace context\n");
      symlinkSync(target, join(home, ".gemini", "config", "GEMINI.md"));
      return target;
    });
    assert.deepEqual(linked, ["project"], "a symlinked global file");
    const ruleFile = scenario("always-rule", (home, repo) => {
      const target = env.write(
        join(repo, ".agents", "rules", "shared.md"),
        "---\ntrigger: always_on\n---\nshared rule\n",
      );
      symlinkSync(target, join(home, ".gemini", "AGENTS.md"));
      return target;
    });
    assert.deepEqual(ruleFile, ["project"], "a global file linked to an always_on rule file");
    const viaParent = scenario("via-parent", (home, repo) => {
      const target = env.write(join(repo, "AGENTS.md"), "workspace context\n");
      const dotfiles = join(env.root, "dotfiles-via-parent");
      mkdirSync(dotfiles, { recursive: true });
      symlinkSync(target, join(dotfiles, "AGENTS.md"));
      rmSync(join(home, ".gemini", "config"), { recursive: true });
      symlinkSync(dotfiles, join(home, ".gemini", "config"));
      return target;
    });
    assert.deepEqual(viaParent, ["project"], "a global file reached through a linked folder");
  });

  test("AG-54: a global file stays when the file it resolves to is not an always-on workspace rule that resolves inside its repository and outside the config folder (oracle: agy 1.6.4 customizations.globalRuleSkipKeys and isGlobalRulePathCanonical)", () => {
    const decision = scenario("decision", (home, repo) => {
      const target = env.write(
        join(repo, ".agents", "rules", "maybe.md"),
        "---\ntrigger: model_decision\ndescription: d\n---\nmaybe rule\n",
      );
      symlinkSync(target, join(home, ".gemini", "config", "AGENTS.md"));
      return target;
    });
    assert.ok(decision.includes("user"), "linked to a model_decision rule");
    const notes = scenario("notes", (home, repo) => {
      const target = env.write(join(repo, "docs", "notes.md"), "notes\n");
      symlinkSync(target, join(home, ".gemini", "config", "AGENTS.md"));
      return target;
    });
    assert.deepEqual(notes, ["user"], "linked to a workspace file that is no rule");
    const inside = scenario("config-inside", (home, repo) => {
      const target = env.write(join(repo, ".agents", "AGENTS.md"), "workspace context\n");
      rmSync(join(home, ".gemini", "config"), { recursive: true });
      symlinkSync(join(repo, ".agents"), join(home, ".gemini", "config"));
      return target;
    });
    assert.ok(inside.includes("user"), "config folder linked into the workspace");
    const outside = scenario("outside", (home, repo) => {
      const target = env.write(join(env.root, "dotfiles-outside", "AGENTS.md"), "shared\n");
      symlinkSync(target, join(repo, "AGENTS.md"));
      symlinkSync(target, join(home, ".gemini", "config", "AGENTS.md"));
      return target;
    });
    assert.ok(outside.includes("user"), "the workspace file itself resolves outside the workspace");
  });

  test("AG-54: a global file that resolves to an always-on rule of a working directory lying inside ~/.gemini is skipped, and the workspace copy loads (oracle: agy 1.6.4 customizations.isGlobalRulePathCanonical and isNestedWorkspaceDir)", () => {
    const home = join(env.root, "home-nested");
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    const repo = env.makeRepo(join("home-nested", ".gemini", "projects", "nested"));
    assert.ok(
      realpathSync(repo).startsWith(`${realpathSync(join(home, ".gemini"))}/`),
      "precondition: the working directory lies inside ~/.gemini",
    );
    const context = env.write(join(repo, "AGENTS.md"), "nested workspace context\n");
    symlinkSync(context, join(home, ".gemini", "config", "GEMINI.md"));
    const rule = env.write(
      join(repo, ".agents", "rules", "shared.md"),
      "---\ntrigger: always_on\n---\nshared rule\n",
    );
    symlinkSync(rule, join(home, ".gemini", "AGENTS.md"));
    const items = antigravity.rules(discoveryContext(env, { cwd: repo, homeDir: home })).items;
    const scopes = (target: string) =>
      items
        .filter((item) => realpathSync(item.path) === realpathSync(target))
        .map((item) => item.scope);
    assert.deepEqual(
      scopes(context),
      ["project"],
      "a global file linked to the workspace AGENTS.md",
    );
    assert.deepEqual(scopes(rule), ["project"], "a global file linked to an always_on rule file");
  });

  function scopesIn(cwd: string, home: string, target: string): string[] {
    return antigravity
      .rules(discoveryContext(env, { cwd, homeDir: home }))
      .items.filter((item) => realpathSync(item.path) === realpathSync(target))
      .map((item) => item.scope);
  }

  test("AG-54: a global file that resolves to a subfolder AGENTS.md linked elsewhere inside the repository is skipped, and the workspace copy loads (oracle: agy 1.6.4 customizations.resolveWorkspaceDirs and globalRuleSkipKeys)", () => {
    const home = join(env.root, "home-repo-root");
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    const repo = env.makeRepo("repo-root-confined");
    const cwd = join(repo, "pkg");
    const target = env.write(join(repo, "docs", "shared.md"), "shared context\n");
    mkdirSync(cwd, { recursive: true });
    symlinkSync(target, join(cwd, "AGENTS.md"));
    symlinkSync(target, join(home, ".gemini", "config", "AGENTS.md"));
    assert.notEqual(realpathSync(cwd), realpathSync(repo), "precondition: cwd is below the root");
    assert.deepEqual(scopesIn(cwd, home, target), ["project"]);
  });

  test("AG-54: a global file that resolves to an always-on rule at the root of a repository lying inside ~/.gemini is skipped when the session starts in a subfolder (oracle: agy 1.6.4 customizations.nestedWorkspaceRoots and resolveWorkspaceDirs)", () => {
    const home = join(env.root, "home-nested-root");
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    const repo = env.makeRepo(join("home-nested-root", ".gemini", "projects", "nested"));
    const cwd = join(repo, "pkg");
    mkdirSync(cwd, { recursive: true });
    const context = env.write(join(repo, "AGENTS.md"), "nested repository context\n");
    symlinkSync(context, join(home, ".gemini", "config", "GEMINI.md"));
    assert.ok(
      realpathSync(repo).startsWith(`${realpathSync(join(home, ".gemini"))}/`),
      "precondition: the repository root lies inside ~/.gemini",
    );
    assert.deepEqual(scopesIn(cwd, home, context), ["project"]);
  });

  test("AG-54: with the working directory equal to ~/.gemini, ~/.gemini/AGENTS.md is a nested workspace rule, so its global copies are skipped and it loads as the workspace copy (oracle: agy 1.6.4 fs.Path.RelativeTo and fs.ComputeRelativePath on equal paths)", () => {
    const home = join(env.root, "home-equal");
    const gemini = env.makeRepo(join("home-equal", ".gemini"));
    mkdirSync(join(gemini, "config"), { recursive: true });
    const context = env.write(join(gemini, "AGENTS.md"), "home workspace context\n");
    symlinkSync(context, join(gemini, "config", "GEMINI.md"));
    assert.deepEqual(scopesIn(gemini, home, context), ["project"]);
  });
});

describe("Claude rule paths", () => {
  const rules = new Map<string, RuleSource>();

  before(async () => {
    const claude: Harness = await loadHarness("claude");
    const dir = join(env.repo, ".claude", "rules");
    const files: Record<string, string> = {
      "list.md": "---\npaths:\n  - 'src/**/*.ts'\n  - 'lib/*.js'\n---\nbody\n",
      "comma.md": '---\npaths: "src/**/*.ts, lib/*.js"\n---\nbody\n',
      "anywhere.md": '---\npaths: "*.md"\n---\nbody\n',
      "anchored.md": '---\npaths: "/*.md"\n---\nbody\n',
      "bracket.md": '---\npaths: "[ab].ts"\n---\nbody\n',
      "plain.md": "no frontmatter\n",
      "broken.md": "---\npaths: [unclosed\n---\nbody\n",
    };
    for (const [name, text] of Object.entries(files)) env.write(join(dir, name), text);
    for (const rule of claude.rules(discoveryContext(env)).items) {
      if (rule.path.startsWith(dir)) rules.set(basename(rule.path), rule);
    }
  });

  test("CC-6 X-3@claude: paths is a YAML list or a comma-separated string (oracle: Claude memory docs, Rule frontmatter reference)", () => {
    for (const name of ["list.md", "comma.md"]) {
      assert.equal(matches(rules.get(name), join(env.repo, "src", "a", "b.ts")), true, name);
      assert.equal(matches(rules.get(name), join(env.repo, "lib", "c.js")), true, name);
      assert.equal(matches(rules.get(name), join(env.repo, "docs", "c.js")), false, name);
    }
  });

  test("CC-6 X-3@claude: a rule without paths, or whose frontmatter does not parse, applies always (oracle: Claude memory docs, Set up rules; Rule frontmatter reference)", () => {
    assert.equal(triggerOf(rules.get("plain.md")), "always");
    assert.equal(triggerOf(rules.get("broken.md")), "always");
  });

  test("X-4@claude: *.md matches at any depth under the base, /*.md only directly in it, and [..] is a bracket class (oracle: Claude memory docs, Path-specific rules)", () => {
    assert.equal(matches(rules.get("anywhere.md"), join(env.repo, "docs", "deep", "a.md")), true);
    assert.equal(matches(rules.get("anchored.md"), join(env.repo, "a.md")), true);
    assert.equal(matches(rules.get("anchored.md"), join(env.repo, "docs", "a.md")), false);
    assert.equal(matches(rules.get("bracket.md"), join(env.repo, "a.ts")), true);
    assert.equal(matches(rules.get("bracket.md"), join(env.repo, "c.ts")), false);
  });
});
