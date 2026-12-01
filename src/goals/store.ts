import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir, asNumber, asRecord, asString, redactText } from "../shared.js";

export type GoalStatus = "active" | "paused" | "complete" | "cancelled";
export type GoalProvider = "pi" | "codex" | "claude" | "antigravity";

export interface GoalSource {
  provider: GoalProvider;
  threadId?: string | undefined;
  goalId?: string | undefined;
  transcriptPath?: string | undefined;
}

export interface Goal {
  version: 1;
  id: string;
  sessionId: string;
  objective: string;
  status: GoalStatus;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  usedSeconds: number;
  activeSince: string | null;
  lastSeenAt: string;
  reason?: string | undefined;
  source: GoalSource;
}

const STATUSES = new Set<GoalStatus>(["active", "paused", "complete", "cancelled"]);
const PROVIDERS = new Set<GoalProvider>(["pi", "codex", "claude", "antigravity"]);

export function goalDir(): string {
  return join(agentDir(), "rosetta", "goals");
}

function goalPath(sessionId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) throw new Error(`Invalid session id: ${sessionId}`);
  return join(goalDir(), `${sessionId}.json`);
}

function parseGoal(value: unknown, sessionId: string): Goal | null {
  const record = asRecord(value);
  const objective = asString(record?.objective);
  const status = asString(record?.status) as GoalStatus | undefined;
  if (!record || !objective || !status || !STATUSES.has(status)) return null;
  const source = asRecord(record.source);
  const provider = asString(source?.provider) as GoalProvider | undefined;
  const now = new Date().toISOString();
  return {
    version: 1,
    id: asString(record.id) ?? randomUUID(),
    sessionId,
    objective,
    status,
    cwd: asString(record.cwd) ?? "",
    createdAt: asString(record.createdAt) ?? now,
    updatedAt: asString(record.updatedAt) ?? now,
    usedSeconds: Math.max(0, asNumber(record.usedSeconds) ?? 0),
    activeSince: asString(record.activeSince) ?? null,
    lastSeenAt: asString(record.lastSeenAt) ?? asString(record.updatedAt) ?? now,
    reason: asString(record.reason),
    source: {
      provider: provider && PROVIDERS.has(provider) ? provider : "pi",
      threadId: asString(source?.threadId),
      goalId: asString(source?.goalId),
      transcriptPath: asString(source?.transcriptPath),
    },
  };
}

export function readGoal(sessionId: string): Goal | null {
  const path = goalPath(sessionId);
  if (!existsSync(path)) return null;
  try {
    return parseGoal(JSON.parse(readFileSync(path, "utf8")), sessionId);
  } catch {
    return null;
  }
}

export function writeGoal(goal: Goal): void {
  const path = goalPath(goal.sessionId);
  mkdirSync(goalDir(), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  writeFileSync(temp, `${JSON.stringify(goal, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export function deleteGoal(sessionId: string): void {
  rmSync(goalPath(sessionId), { force: true });
}

function ms(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function elapsedSeconds(
  goal: Pick<Goal, "usedSeconds" | "activeSince" | "status">,
  now = Date.now(),
): number {
  const since = goal.status === "active" ? ms(goal.activeSince) : undefined;
  const open = since === undefined ? 0 : Math.max(0, (now - since) / 1000);
  return Math.max(0, goal.usedSeconds + open);
}

export function stopClock(goal: Goal, now = Date.now()): Goal {
  return {
    ...goal,
    usedSeconds: elapsedSeconds(goal, now),
    activeSince: null,
    lastSeenAt: new Date(now).toISOString(),
  };
}

export function recoverClock(goal: Goal, now = Date.now()): Goal {
  const since = ms(goal.activeSince);
  const lastSeen = ms(goal.lastSeenAt);
  let used = goal.usedSeconds;
  if (since !== undefined && lastSeen !== undefined && lastSeen > since)
    used += (lastSeen - since) / 1000;
  const iso = new Date(now).toISOString();
  return {
    ...goal,
    usedSeconds: used,
    activeSince: goal.status === "active" ? iso : null,
    lastSeenAt: iso,
  };
}

export function heartbeat(goal: Goal, now = Date.now()): Goal {
  return { ...goal, lastSeenAt: new Date(now).toISOString() };
}

export function cleanObjective(objective: string): string {
  const cleaned = redactText(objective).trim();
  if (!cleaned) throw new Error("The objective is empty after removing credential-like text.");
  return cleaned;
}

export interface NewGoal {
  sessionId: string;
  cwd: string;
  objective: string;
  status?: GoalStatus | undefined;
  usedSeconds?: number | undefined;
  source?: GoalSource | undefined;
}

export function createGoal(input: NewGoal, now = Date.now()): Goal {
  const iso = new Date(now).toISOString();
  const status = input.status ?? "active";
  return {
    version: 1,
    id: randomUUID(),
    sessionId: input.sessionId,
    objective: cleanObjective(input.objective),
    status,
    cwd: input.cwd,
    createdAt: iso,
    updatedAt: iso,
    usedSeconds: Math.max(0, input.usedSeconds ?? 0),
    activeSince: status === "active" ? iso : null,
    lastSeenAt: iso,
    source: input.source ?? { provider: "pi" },
  };
}

export function transition(goal: Goal, next: GoalStatus, reason?: string, now = Date.now()): Goal {
  if (goal.status === next) throw new Error(`The goal is already ${label(next)}.`);
  if (next === "active" && goal.status !== "paused")
    throw new Error(`A ${label(goal.status)} goal cannot be resumed. Set a new goal instead.`);
  if (next === "paused" && goal.status !== "active")
    throw new Error(`Only an active goal can be paused; this one is ${label(goal.status)}.`);
  if (
    (next === "complete" || next === "cancelled") &&
    goal.status !== "active" &&
    goal.status !== "paused"
  ) {
    throw new Error(`The goal is already ${label(goal.status)}.`);
  }
  const stopped = stopClock(goal, now);
  const iso = new Date(now).toISOString();
  return {
    ...stopped,
    status: next,
    updatedAt: iso,
    activeSince: next === "active" ? iso : null,
    reason: reason?.trim() ? redactText(reason.trim()) : undefined,
  };
}

export function label(status: GoalStatus): string {
  return status === "complete" ? "completed" : status;
}

export function importedStatus(status: string): GoalStatus {
  const normalized = status.toLowerCase();
  if (normalized === "active") return "active";
  if (normalized === "complete" || normalized === "completed" || normalized === "achieved")
    return "complete";
  if (normalized === "cancelled" || normalized === "canceled" || normalized === "cleared")
    return "cancelled";
  return "paused";
}
