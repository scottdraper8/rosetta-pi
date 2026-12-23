import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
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

  test("AG-6: triggers always_on, model_decision and manual are read exactly after trimming (oracle: agy 1.6.3 parseRuleFile; Antigravity rules docs)", () => {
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

  test("AG-7: globs wins over glob when non-empty, and glob is used when globs is empty (oracle: agy 1.6.3 RuleFrontmatter, globStringToGlobList)", () => {
    const globs = rules.get("globs.md");
    assert.equal(matches(globs, join(env.repo, "a.py")), true);
    assert.equal(matches(globs, join(env.repo, "a_test.py")), true);
    assert.equal(matches(globs, join(env.repo, "a.md")), false);
    assert.equal(matches(rules.get("glob-fallback.md"), join(env.repo, "a.md")), true);
  });

  test("AG-7: a YAML list in globs fails frontmatter decoding: the rule is not loaded and is reported (oracle: agy 1.6.3 globs is a Go string; failed to parse frontmatter yaml)", () => {
    assert.equal(rules.has("list.md"), false);
    assert.ok(diagnostics.includes("list.md"), diagnostics);
  });

  test("X-4@antigravity: globs match absolute paths and file names, so a workspace-relative pattern needs **/ and braces are not expanded (oracle: agy 1.6.3 embedded rule-migration skill)", () => {
    const relative = rules.get("relative.md");
    assert.equal(matches(relative, join(env.repo, "src", "a", "x.ts")), false);
    assert.equal(matches(relative, join(env.repo, "pkg", "lib", "x.ts")), true);
    assert.equal(matches(rules.get("braces.md"), join(env.repo, "x.ts")), false);
    assert.equal(matches(rules.get("globs.md"), join(env.repo, "deep", "dir", "a.py")), true);
  });

  test("AG-8 X-3@antigravity: a rule's description comes from description, as YAML (block scalars included), never from summary (oracle: agy 1.6.3 RuleFrontmatter yaml tags, yaml.v3)", () => {
    assert.equal(rules.get("decision.md")?.description, "when relevant");
    assert.equal(rules.get("summary.md")?.description, undefined);
    const block = rules.get("block.md")?.description ?? "";
    assert.ok(block.includes("first line") && block.includes("second line"), block);
  });
});

test("AG-54: a global rules file that is a symlink to a workspace rule loads once, from the workspace (oracle: agy 1.6.3 changelog, 1.6.2 entry; customizations.globalRuleSkipKeys)", async () => {
  const antigravity = await loadHarness("antigravity");
  const repo = env.makeRepo("linked");
  const context = env.write(join(repo, ".agents", "AGENTS.md"), "workspace context\n");
  const rule = env.write(
    join(repo, ".agents", "rules", "shared.md"),
    "---\ntrigger: always_on\n---\nshared rule\n",
  );
  const config = join(env.home, ".gemini", "config");
  mkdirSync(join(config, "rules"), { recursive: true });
  symlinkSync(context, join(config, "AGENTS.md"));
  symlinkSync(rule, join(config, "rules", "shared.md"));
  const items = antigravity.rules(discoveryContext(env, { cwd: repo })).items;
  for (const target of [context, rule]) {
    const loaded = items.filter((item) => realpathSync(item.path) === realpathSync(target));
    assert.deepEqual(
      loaded.map((item) => [item.scope, item.path]),
      [["project", target]],
    );
  }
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
