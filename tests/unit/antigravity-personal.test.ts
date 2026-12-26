import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createTestEnv, json } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

test("AG-53 AG-9: .gemini/config.json at the repository root names a personal folder whose {user} is $USER; its .agents/ rules load and its skills precede the project's own (oracle: Antigravity customization-discovery docs, Personal folders in a shared repository and Which customization wins; agy 1.6.4 customizations.personalConfigDirs replaces only the first {user})", async () => {
  const env = createTestEnv();
  try {
    const harness = await loadHarness("antigravity");
    env.write(
      join(env.repo, ".gemini", "config.json"),
      json({ personal_customization_dir: "people/{user}/{user}" }),
    );
    const personal = join(env.repo, "people", "alex", "{user}", ".agents");
    env.write(join(personal, "skills", "deploy", "SKILL.md"), "---\nname: deploy\n---\npersonal\n");
    env.write(
      join(env.repo, ".agents", "skills", "deploy", "SKILL.md"),
      "---\nname: deploy\n---\nteam\n",
    );
    env.write(
      join(personal, "rules", "style.md"),
      "---\ntrigger: always_on\n---\nPersonal style.\n",
    );

    const ctx = discoveryContext(env, { env: { ...process.env, USER: "alex" } });
    const skillRoots = harness.skills(ctx).items.map((root) => root.path);
    const personalRoot = skillRoots.indexOf(join(personal, "skills"));
    const projectRoot = skillRoots.indexOf(join(env.repo, ".agents", "skills"));
    assert.ok(projectRoot >= 0, "precondition: the project's skills root is found");
    assert.ok(personalRoot >= 0 && personalRoot < projectRoot, JSON.stringify(skillRoots));
    const rules = harness.rules(ctx).items;
    assert.deepEqual(
      rules.filter((rule) => rule.path === join(personal, "rules", "style.md")).map((r) => r.body),
      ["Personal style."],
    );

    const other = discoveryContext(env, { env: { ...process.env, USER: "sam" } });
    assert.ok(
      !harness.skills(other).items.some((root) => root.path.startsWith(join(env.repo, "people"))),
      "control: another user's folder is not read",
    );
  } finally {
    env.dispose();
  }
});
