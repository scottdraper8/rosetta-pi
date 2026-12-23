import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { type PiObservation, reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

/** Tool results the model saw in request `index`. */
const resultsIn = (observed: PiObservation, index: number) =>
  (observed.requests[index] ?? [])
    .filter((message) => message.role === "toolResult")
    .map((message) => message.text)
    .join("\n");

const order = (text: string, markers: string[]) => markers.map((marker) => text.indexOf(marker));

test("CC-4: a subdirectory's CLAUDE.md and CLAUDE.local.md stay out of the launch context and load once a file there is read, top directory first, each once (oracle: Claude memory docs, How CLAUDE.md files load)", async () => {
  const repo = env.makeRepo("nested-read");
  saveTrust(env, repo, true);
  env.write(join(repo, "api", "CLAUDE.md"), "api-memory-marker\n");
  env.write(join(repo, "api", "CLAUDE.local.md"), "api-local-marker\n");
  env.write(join(repo, "api", "tests", "CLAUDE.md"), "tests-memory-marker\n");
  env.write(join(repo, "api", "tests", "one.ts"), "one\n");
  env.write(join(repo, "api", "tests", "two.ts"), "two\n");
  const session = await startSession({
    env,
    cwd: repo,
    responses: [
      toolTurn("read", { path: "api/tests/one.ts" }),
      toolTurn("read", { path: "api/tests/two.ts" }),
      reply("done"),
    ],
  });
  await session.prompt("go");
  await session.end();
  const launch = session.observed.systemPrompts[0] ?? "";
  assert.doesNotMatch(launch, /memory-marker|local-marker/);
  const firstRead = resultsIn(session.observed, 1);
  const [api, local, tests] = order(firstRead, [
    "api-memory-marker",
    "api-local-marker",
    "tests-memory-marker",
  ]);
  assert.ok((api ?? -1) >= 0 && (local ?? -1) > (api ?? -1) && (tests ?? -1) > (local ?? -1));
  const secondRead = resultsIn(session.observed, 2).replace(firstRead, "");
  assert.doesNotMatch(secondRead, /memory-marker|local-marker/, "each file loads once");
});

test("CC-4: writing a file in a subdirectory loads its CLAUDE.md, and so does a single-file Bash view, but not a piped one (oracle: Claude memory docs, How CLAUDE.md files load; tools reference, Edit tool behavior)", async () => {
  const repo = env.makeRepo("nested-write-bash");
  saveTrust(env, repo, true);
  env.write(join(repo, "web", "CLAUDE.md"), "web-memory-marker\n");
  env.write(join(repo, "docs", "CLAUDE.md"), "docs-memory-marker\n");
  env.write(join(repo, "docs", "guide.md"), "guide text\n");
  env.write(join(repo, "lib", "CLAUDE.md"), "lib-memory-marker\n");
  env.write(join(repo, "lib", "notes.md"), "notes text\n");
  const session = await startSession({
    env,
    cwd: repo,
    responses: [
      toolTurn("write", { path: "web/page.ts", content: "page\n" }),
      toolTurn("bash", { command: "cat lib/notes.md|cat" }),
      toolTurn("bash", { command: "sed -n '1,1p' docs/guide.md" }),
      reply("done"),
    ],
  });
  await session.prompt("go");
  await session.end();
  assert.match(resultsIn(session.observed, 1), /web-memory-marker/);
  assert.doesNotMatch(resultsIn(session.observed, 2), /lib-memory-marker/);
  assert.match(resultsIn(session.observed, 3), /docs-memory-marker/);
});

test("CC-4: with no CLAUDE.md in the working directory or above, a subdirectory's AGENTS.md loads when a file there is read, not when one is written, and never beside a CLAUDE.md of its own (oracle: Claude memory docs, When Claude Code reads AGENTS.md)", async () => {
  const repo = env.makeRepo("nested-agents");
  saveTrust(env, repo, true);
  env.write(join(repo, "svc", "AGENTS.md"), "svc-agents-marker\n");
  env.write(join(repo, "svc", "main.ts"), "main\n");
  env.write(join(repo, "app", "AGENTS.md"), "app-agents-marker\n");
  env.write(join(repo, "ui", "AGENTS.md"), "ui-agents-marker\n");
  env.write(join(repo, "ui", "CLAUDE.md"), "ui-memory-marker\n");
  env.write(join(repo, "ui", "view.ts"), "view\n");
  const session = await startSession({
    env,
    cwd: repo,
    responses: [
      toolTurn("write", { path: "app/new.ts", content: "new\n" }),
      toolTurn("read", { path: "svc/main.ts" }),
      toolTurn("read", { path: "ui/view.ts" }),
      reply("done"),
    ],
  });
  await session.prompt("go");
  await session.end();
  assert.doesNotMatch(resultsIn(session.observed, 1), /app-agents-marker/);
  assert.match(resultsIn(session.observed, 2), /svc-agents-marker/);
  const ui = resultsIn(session.observed, 3);
  assert.match(ui, /ui-memory-marker/);
  assert.doesNotMatch(ui, /ui-agents-marker/);
});

test("CC-4: an on-demand CLAUDE.md over 40,000 characters reaches the model cut to its start with a note to read the rest (oracle: Claude memory docs, Claude ignores the end of my subdirectory CLAUDE.md)", async () => {
  const repo = env.makeRepo("nested-limit");
  saveTrust(env, repo, true);
  env.write(
    join(repo, "big", "CLAUDE.md"),
    `big-start-marker${"x".repeat(45_000)}big-end-marker\n`,
  );
  env.write(join(repo, "big", "file.ts"), "file\n");
  const session = await startSession({
    env,
    cwd: repo,
    responses: [toolTurn("read", { path: "big/file.ts" }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  const result = resultsIn(session.observed, 1);
  assert.match(result, /big-start-marker/);
  assert.doesNotMatch(result, /big-end-marker/);
  assert.match(result, /Read the file for the rest/);
});
