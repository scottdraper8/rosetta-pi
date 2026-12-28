import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

async function firstUserText(input: string): Promise<string> {
  const session = await startSession({ env, responses: [reply("ok")] });
  await session.prompt(input);
  await session.end();
  return (
    session.observed.requests[0]
      ?.filter((m) => m.role === "user")
      .map((m) => m.text)
      .join("\n") ?? ""
  );
}

test("CC-10 X-10@claude PI-33: a command in .claude/commands/frontend/ is /frontend:component and renders Claude's 0-based $0 and $1 (oracle: Claude skills docs, commands and argument substitution)", async () => {
  env.write(
    join(env.home, ".claude", "commands", "frontend", "component.md"),
    "Build component $0 with style $1 (all: $ARGUMENTS).\n",
  );
  const text = await firstUserText("/frontend:component Button primary");
  assert.match(text, /Build component Button with style primary \(all: Button primary\)\./);
});

test("GK-4: a Grok command file's valid frontmatter name becomes the command name (oracle: Grok 2.0.30 user guide, Skill Locations, 'Each file becomes a slash command named after the file (or after a valid `name` in its frontmatter)')", async () => {
  env.write(
    join(env.grokHome, "commands", "release-notes.md"),
    "---\nname: ship-it\ndescription: Ship\n---\nShip marker GROK-CMD-51b0.\n",
  );
  const text = await firstUserText("/ship-it now");
  assert.match(text, /GROK-CMD-51b0/);
});
