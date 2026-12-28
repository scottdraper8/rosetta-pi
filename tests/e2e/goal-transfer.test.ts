import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createTestEnv } from "../support/env.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());

const sessionDir = join(env.root, "sessions");
const CONFIRM_TITLE = "Continue this goal in Pi?";
const SOURCE_REPLY = "source-only reply";

interface Snapshot {
  status: string;
  usedSeconds: number;
  activeSince: number | null;
}

const goalFile = (sessionId: string) => join(env.agentDir, "rosetta", "goals", `${sessionId}.json`);
const record = (sessionId: string) => JSON.parse(readFileSync(goalFile(sessionId), "utf8"));
const fingerprint = (path: string) => ({
  path,
  bytes: readFileSync(path).toString("base64"),
  mtimeMs: statSync(path).mtimeMs,
});

async function open(options: {
  cwd?: string;
  file?: string;
  mode?: "print";
  responses?: FauxResponseStep[];
}) {
  const cwd = options.cwd ?? env.repo;
  const manager = options.file
    ? SessionManager.open(options.file, sessionDir)
    : SessionManager.create(cwd, sessionDir);
  let snapshot: Snapshot | null = null;
  let request = () => {};
  const session = await startSession({
    env,
    cwd,
    sessionManager: manager,
    tools: ["goal"],
    responses: options.responses ?? [],
    ...(options.mode ? { mode: options.mode } : { confirm: true }),
    extensions: [
      (pi) => {
        pi.events.on("rosetta:goal", (value) => {
          snapshot = value as Snapshot | null;
        });
        request = () => pi.events.emit("rosetta:goal:request", undefined);
      },
    ],
  });
  return {
    ...session,
    id: manager.getSessionId(),
    file: () => manager.getSessionFile() ?? "",
    goal(): Snapshot | null {
      request();
      return snapshot;
    },
    importConfirms: () => session.confirms.filter((confirm) => confirm.title === CONFIRM_TITLE),
  };
}

type Opened = Awaited<ReturnType<typeof open>>;

const settingTurns = (objective: string, beforePause?: () => Promise<void>): FauxResponseStep[] => [
  toolTurn("goal", { action: "set", objective }),
  async () => {
    await beforePause?.();
    return toolTurn("goal", { action: "pause", reason: "handing over" });
  },
  reply(SOURCE_REPLY),
];

async function sessionWithPausedGoal(
  objective: string,
  options: { cwd?: string; accrueMs?: number } = {},
): Promise<Opened> {
  const session = await open({
    ...(options.cwd ? { cwd: options.cwd } : {}),
    responses: settingTurns(objective, () => sleep(options.accrueMs ?? 0)),
  });
  await session.prompt("work on the goal");
  assert.equal(
    session.goal()?.status,
    "paused",
    "precondition: the session's own model set the goal and paused it",
  );
  return session;
}

async function pausedSource(objective: string, options: { cwd?: string; accrueMs?: number } = {}) {
  const source = await sessionWithPausedGoal(objective, options);
  await source.end();
  assert.ok(existsSync(source.file()), "precondition: the source session is stored in a file");
  return source;
}

function assertRefusal(destination: Opened, reason: RegExp) {
  assert.match(destination.notifications.at(-1) ?? "", reason);
  assert.equal(destination.importConfirms().length, 0, "no import was offered");
}

async function assertRefused(destination: Opened, sourceId: string, reason: RegExp) {
  await destination.prompt(`/goal import ${sourceId}`);
  assertRefusal(destination, reason);
}

test("a paused Pi goal imported by its session id into a new session keeps its objective and elapsed time through reopening and resuming, records its source, and arrives without the source conversation (reason: rosetta-debug reference, Goal transfer between Pi sessions, rosetta's own feature that no harness defines)", async () => {
  const objective = "migrate the parser to the streaming API";
  const source = await pausedSource(objective, { accrueMs: 1200 });
  const sourceGoal = record(source.id);
  assert.ok(sourceGoal.usedSeconds >= 1, "precondition: the source goal accrued over a second");

  const destination = await open({ responses: [reply("noted")] });
  await destination.prompt(`/goal import ${source.id}`);
  const offered = destination.importConfirms();
  assert.equal(offered.length, 1, "the import asked for confirmation once");
  assert.match(offered[0]?.message ?? "", new RegExp(objective));
  assert.match(offered[0]?.message ?? "", /stays paused in session .*Do not also resume it there/);
  assert.match(
    destination.notifications.at(-1) ?? "",
    /stays paused in session .*Do not also resume it there/,
  );
  assert.deepEqual(destination.goal(), {
    status: "paused",
    usedSeconds: sourceGoal.usedSeconds,
    activeSince: null,
  });
  const imported = record(destination.id);
  assert.equal(imported.objective, objective);
  assert.deepEqual(imported.source, { provider: "pi", threadId: source.id, goalId: sourceGoal.id });

  await destination.prompt("note the plan");
  const destinationFile = destination.file();
  await destination.end();
  assert.ok(existsSync(destinationFile), "precondition: the destination session is stored");

  const reopened = await open({
    file: destinationFile,
    mode: "print",
    responses: [
      async () => {
        await sleep(1100);
        return toolTurn("goal", { action: "pause", reason: "checkpoint" });
      },
      reply("checkpoint reached"),
    ],
  });
  assert.equal(reopened.id, destination.id, "precondition: the destination session reopened");
  assert.deepEqual(reopened.goal(), {
    status: "paused",
    usedSeconds: sourceGoal.usedSeconds,
    activeSince: null,
  });
  await reopened.prompt("/goal resume");
  const resumed = reopened.goal();
  await reopened.end();
  assert.equal(resumed?.status, "paused", "precondition: the resumed run paused the goal again");
  assert.ok(
    (resumed?.usedSeconds ?? 0) >= sourceGoal.usedSeconds + 1,
    "resuming adds to the transferred time instead of restarting it",
  );
  const sent = reopened.observed.requests.flatMap((messages) => messages.map((m) => m.text));
  assert.ok(
    sent.some((text) => text.includes(`Goal resumed: ${objective}`)),
    "precondition: the resumed run reached the model",
  );
  assert.ok(
    !sent.some((text) => text.includes(SOURCE_REPLY)),
    "the source conversation is not in the destination's context",
  );
});

test("importing a Pi goal leaves the source session's goal record and session file byte-for-byte unchanged, modification times included (reason: rosetta-debug reference, Goal transfer between Pi sessions leaves the source untouched)", async () => {
  const source = await pausedSource("document the cache layout");
  const files = [goalFile(source.id), source.file()];
  const before = files.map(fingerprint);
  const destination = await open({});
  await destination.prompt(`/goal import ${source.id}`);
  assert.equal(destination.goal()?.status, "paused", "precondition: the goal was imported");
  await destination.end();
  assert.deepEqual(files.map(fingerprint), before);
});

test("a Pi goal that is still active in its running session is not imported (reason: two sessions must not work on one goal at once)", async () => {
  const destination = await open({});
  let statusDuringImport: string | undefined;
  const source: Opened = await open({
    responses: settingTurns("shorten the build", async () => {
      statusDuringImport = record(source.id).status;
      await destination.prompt(`/goal import ${source.id}`);
    }),
  });
  await source.prompt("work on the goal");
  await source.end();
  assert.equal(statusDuringImport, "active", "precondition: the source goal was active");
  assertRefusal(destination, /is active\. Pause it in that session first/);
  assert.equal(destination.goal(), null);
  await destination.end();
});

test("an id with no Pi goal record is not imported (reason: the import needs an exact source session id)", async () => {
  const missing = "019a0000-0000-7000-8000-000000000000";
  assert.ok(!existsSync(goalFile(missing)), "precondition: no goal is stored for the id");
  const destination = await open({});
  await assertRefused(destination, missing, /No Pi goal was found for session/);
  assert.equal(destination.goal(), null);
  await destination.end();
});

test("a malformed Pi goal record is not imported and is left as it is (reason: the import must not guess an objective or elapsed time)", async () => {
  const source = await pausedSource("tidy the release script");
  const valid = record(source.id);
  const destination = await open({});
  for (const content of ["{ not json", `${JSON.stringify({ ...valid, usedSeconds: "20m" })}\n`]) {
    writeFileSync(goalFile(source.id), content);
    await assertRefused(destination, source.id, /has a malformed record and was not imported/);
    assert.equal(readFileSync(goalFile(source.id), "utf8"), content);
  }
  assert.equal(destination.goal(), null);
  await destination.end();
});

test("a session's own id is not imported into it (reason: a goal cannot be transferred to the session that holds it)", async () => {
  const session = await sessionWithPausedGoal("profile the startup path");
  const before = fingerprint(goalFile(session.id));
  await assertRefused(session, session.id, /That is this session's id/);
  assert.deepEqual(fingerprint(goalFile(session.id)), before);
  await session.end();
});

test("a Pi goal set in another repository is not imported (reason: rosetta-debug reference, Goal import scope, the session's repository or, outside one, its working directory)", async () => {
  const elsewhere = env.makeRepo("elsewhere");
  const source = await pausedSource("port the CLI flags", { cwd: elsewhere });
  const destination = await open({});
  await assertRefused(
    destination,
    source.id,
    /was set in .*elsewhere, which is not in this session's repository/,
  );
  assert.equal(destination.goal(), null);
  await destination.end();
});

test("a session that already has a goal does not import another over it (reason: an import must never silently replace the destination goal)", async () => {
  const source = await pausedSource("retire the legacy endpoint");
  const destination = await sessionWithPausedGoal("keep the destination's own goal");
  const before = fingerprint(goalFile(destination.id));
  await assertRefused(destination, source.id, /already has a goal/);
  assert.deepEqual(fingerprint(goalFile(destination.id)), before);
  await destination.end();
});
