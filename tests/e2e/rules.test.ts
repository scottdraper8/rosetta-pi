import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

test("PI-4 CC-6: a CLAUDE.md that Pi loads as a context file reaches the model once, not again as a rosetta rule (oracle: Pi loads CLAUDE.md from cwd and ancestors; reason: rosetta drops a rule that is one of Pi's context files)", async () => {
  env.write(join(env.repo, "CLAUDE.md"), "Marker CLAUDE-MD-7d1f: always run the linter.\n");
  env.write(join(env.repo, ".claude", "rules", "always.md"), "Marker RULE-ALWAYS-3c9e.\n");
  const session = await startSession({ env, responses: [reply("ok")] });
  await session.prompt("hello");
  await session.end();
  const system = session.observed.systemPrompts[0] ?? "";
  assert.equal(
    occurrences(system, "RULE-ALWAYS-3c9e"),
    1,
    "control: rosetta's Claude rules reach the model",
  );
  assert.equal(occurrences(system, "CLAUDE-MD-7d1f"), 1);
});

test("CC-5 CC-6 X-4@claude: a nested .claude/rules/sub rule with paths attaches after reading a file matching relative to the directory holding .claude, not the repository root (oracle: Claude memory docs, path-specific rules)", async () => {
  const pkg = join(env.repo, "packages", "app");
  env.write(
    join(pkg, ".claude", "rules", "sub", "typescript.md"),
    '---\npaths:\n  - "src/*.ts"\n---\nMarker RULE-TS-3c9a: use strict types.\n',
  );
  const atRoot = env.write(join(env.repo, "src", "root.ts"), "export const root = 1;\n");
  const inPackage = env.write(join(pkg, "src", "app.ts"), "export const app = 1;\n");
  const session = await startSession({
    env,
    cwd: pkg,
    responses: [
      toolTurn("read", { path: atRoot }),
      toolTurn("read", { path: inPackage }),
      reply("done"),
    ],
  });
  await session.prompt("read both files");
  await session.end();
  const results = session.observed.requests.at(-1)?.filter((m) => m.role === "toolResult") ?? [];
  assert.equal(results.length, 2);
  assert.equal(
    occurrences(results[0]?.text ?? "", "RULE-TS-3c9a"),
    0,
    "repo-root src/ does not match",
  );
  assert.equal(
    occurrences(results[1]?.text ?? "", "RULE-TS-3c9a"),
    1,
    "attached to the matching read",
  );
});

test("CC-6: a rule with paths does not load when a shell command changes a matching file with sed -i, and loads when the file is read (oracle: Claude memory docs, Path-specific rules)", async () => {
  const pkg = join(env.repo, "packages", "shell");
  env.write(
    join(pkg, ".claude", "rules", "typescript.md"),
    '---\npaths:\n  - "src/*.ts"\n---\nMarker RULE-SED-5b2e: use strict types.\n',
  );
  const file = env.write(join(pkg, "src", "app.ts"), "export const app = 1;\n");
  const session = await startSession({
    env,
    cwd: pkg,
    responses: [
      toolTurn("bash", { command: "sed -i.bak 's/1/2/w /dev/stdout' src/app.ts" }),
      toolTurn("read", { path: file }),
      reply("done"),
    ],
  });
  await session.prompt("edit then read");
  await session.end();
  const results = session.observed.requests.at(-1)?.filter((m) => m.role === "toolResult") ?? [];
  assert.equal(results.length, 2);
  assert.match(results[0]?.text ?? "", /app = 2/, "control: sed changed the file and printed");
  assert.equal(occurrences(results[0]?.text ?? "", "RULE-SED-5b2e"), 0);
  assert.equal(occurrences(results[1]?.text ?? "", "RULE-SED-5b2e"), 1);
});
