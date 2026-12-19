import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  asNumber,
  asRecord,
  asString,
  codexHome,
  findRepoRoot,
  forEachLine,
  grokHome,
  inSessionScope,
  isDirectory,
  isFile,
  isWithin,
  readJson,
  readText,
  realOrResolved,
} from "../shared.js";
import { type GoalProvider, type GoalStatus, importedStatus } from "./store.js";

export interface GoalCandidate {
  provider: Exclude<GoalProvider, "pi">;
  objective: string;
  providerStatus: string;
  status: GoalStatus;
  usedSeconds?: number | undefined;
  timeIsEstimate: boolean;
  cwd?: string | undefined;
  updatedMs: number;
  threadId?: string | undefined;
  goalId?: string | undefined;
  transcriptPath?: string | undefined;
}

const CLAUDE_CLEAR = new Set(["clear", "stop", "off", "reset", "none", "cancel"]);
const CLAUDE_SCAN_LIMIT = 60;

let sqliteModule: Promise<typeof import("node:sqlite")> | undefined;

function loadSqlite(): Promise<typeof import("node:sqlite")> {
  if (!sqliteModule) {
    const emitWarning = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const message = typeof warning === "string" ? warning : warning.message;
      if (message.includes("SQLite is an experimental feature")) return;
      Reflect.apply(emitWarning, process, [warning, ...rest]);
    }) as typeof process.emitWarning;
    sqliteModule = import("node:sqlite").finally(() => {
      process.emitWarning = emitWarning;
    });
  }
  return sqliteModule;
}

async function withReadonlyDb<T>(path: string, fn: (db: DatabaseSync) => T): Promise<T> {
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function lookupCodexThread(
  id: string,
): Promise<{ cwd?: string | undefined; rolloutPath?: string | undefined } | undefined> {
  const statePath = join(codexHome(), "state_5.sqlite");
  if (!isFile(statePath)) return undefined;
  return withReadonlyDb(statePath, (db) => {
    const row = asRecord(db.prepare("SELECT cwd, rollout_path FROM threads WHERE id = ?").get(id));
    if (!row) return undefined;
    return { cwd: asString(row.cwd), rolloutPath: asString(row.rollout_path) };
  });
}

export async function codexGoals(sessionCwd: string): Promise<GoalCandidate[]> {
  const goalsPath = join(codexHome(), "goals_1.sqlite");
  if (!isFile(goalsPath)) return [];
  const rows = await withReadonlyDb(goalsPath, (db) =>
    db
      .prepare(
        "SELECT thread_id, goal_id, objective, status, updated_at_ms, time_used_seconds FROM thread_goals ORDER BY updated_at_ms DESC",
      )
      .all(),
  );
  const candidates: GoalCandidate[] = [];
  for (const value of rows) {
    const row = asRecord(value);
    const threadId = asString(row?.thread_id);
    const objective = asString(row?.objective);
    const providerStatus = asString(row?.status);
    if (!threadId || !objective || !providerStatus) continue;
    const thread = await lookupCodexThread(threadId);
    if (!inSessionScope(thread?.cwd, sessionCwd)) continue;
    candidates.push({
      provider: "codex",
      objective,
      providerStatus,
      status: importedStatus(providerStatus),
      usedSeconds: asNumber(row?.time_used_seconds),
      timeIsEstimate: false,
      cwd: thread?.cwd,
      updatedMs: asNumber(row?.updated_at_ms) ?? 0,
      threadId,
      goalId: asString(row?.goal_id),
      transcriptPath:
        thread?.rolloutPath && isFile(thread.rolloutPath) ? thread.rolloutPath : undefined,
    });
  }
  return candidates;
}

export function claudeProjectKey(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

function claudeCommand(text: string): { name: string; args: string } | undefined {
  const name = text.match(/<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/)?.[1];
  if (!name) return undefined;
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? "";
  return { name, args: args.trim() };
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => asString(asRecord(block)?.text) ?? "").join("\n");
}

export async function readClaudeGoal(path: string): Promise<GoalCandidate | undefined> {
  let cwd: string | undefined;
  let objective: string | undefined;
  let setAt: number | undefined;
  let lastAt: number | undefined;
  let status: GoalStatus = "paused";
  let providerStatus = "inactive";
  let sessionId: string | undefined;
  await forEachLine(path, (line) => {
    if (!line?.includes("goal")) {
      if (line) {
        const stamp = line.match(/"timestamp"\s*:\s*"([^"]+)"/)?.[1];
        const ms = stamp ? Date.parse(stamp) : NaN;
        if (Number.isFinite(ms)) lastAt = ms;
      }
      return;
    }
    let rec: Record<string, unknown> | undefined;
    try {
      rec = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (!rec) return;
    const ms = Date.parse(asString(rec.timestamp) ?? "");
    if (Number.isFinite(ms)) lastAt = ms;
    cwd = asString(rec.cwd) ?? cwd;
    sessionId = asString(rec.sessionId) ?? sessionId;
    const type = asString(rec.type);
    if (type === "user") {
      const command = claudeCommand(messageText(asRecord(rec.message)?.content));
      if (command?.name !== "goal" || !command.args) return;
      if (CLAUDE_CLEAR.has(command.args.toLowerCase())) {
        if (objective) {
          status = "cancelled";
          providerStatus = "cleared";
        }
        return;
      }
      objective = command.args;
      setAt = Number.isFinite(ms) ? ms : undefined;
      status = "paused";
      providerStatus = "set";
      return;
    }
  });
  if (!objective) return undefined;
  const id = sessionId ?? basename(path, ".jsonl");
  return {
    provider: "claude",
    objective,
    providerStatus,
    status,
    usedSeconds:
      setAt !== undefined && lastAt !== undefined && lastAt > setAt
        ? (lastAt - setAt) / 1000
        : undefined,
    timeIsEstimate: true,
    cwd,
    updatedMs: lastAt ?? 0,
    threadId: id,
    transcriptPath: path,
  };
}

export async function claudeGoals(sessionCwd: string): Promise<GoalCandidate[]> {
  const root = join(homedir(), ".claude", "projects");
  if (!isDirectory(root)) return [];
  const scope = findRepoRoot(sessionCwd) ?? realOrResolved(sessionCwd);
  const key = claudeProjectKey(scope);
  const files: Array<{ path: string; mtime: number }> = [];
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || (dir.name !== key && !dir.name.startsWith(`${key}-`))) continue;
    for (const file of readdirSync(join(root, dir.name), { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const path = join(root, dir.name, file.name);
      try {
        files.push({ path, mtime: statSync(path).mtimeMs });
      } catch {}
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const candidates: GoalCandidate[] = [];
  for (const file of files.slice(0, CLAUDE_SCAN_LIMIT)) {
    const goal = await readClaudeGoal(file.path);
    if (goal && inSessionScope(goal.cwd, sessionCwd))
      candidates.push({ ...goal, updatedMs: goal.updatedMs || file.mtime });
  }
  return candidates;
}

function antigravityBrainDirs(): string[] {
  const roots = [
    join(homedir(), ".gemini", "antigravity", "brain"),
    join(homedir(), ".gemini", "antigravity-cli", "brain"),
  ];
  const dirs: string[] = [];
  for (const root of roots) {
    if (!isDirectory(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(root, entry.name));
    }
  }
  return dirs;
}

function readIfFile(path: string): string {
  try {
    return isFile(path) ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

function referencesScope(text: string, scope: string, sessionCwd: string): boolean {
  for (const match of text.matchAll(/(?:file:\/\/\/?)?((?:[A-Za-z]:)?[\\/][^\s)"'\]>`]+)/g)) {
    let path = match[1];
    if (path === undefined) continue;
    try {
      path = decodeURI(path);
    } catch {
      continue;
    }
    if (isWithin(scope, path) && inSessionScope(path, sessionCwd)) return true;
  }
  return false;
}

function firstHeading(markdown: string): string | undefined {
  const heading = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading;
  return markdown
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("---"));
}

export function antigravityGoals(sessionCwd: string): GoalCandidate[] {
  const scope = findRepoRoot(sessionCwd) ?? realOrResolved(sessionCwd);
  const candidates: GoalCandidate[] = [];
  for (const dir of antigravityBrainDirs()) {
    const plan = readIfFile(join(dir, "implementation_plan.md"));
    const task = readIfFile(join(dir, "task.md"));
    if (!plan && !task) continue;
    let metadata = "";
    try {
      for (const name of readdirSync(dir))
        if (name.endsWith(".metadata.json")) metadata += readIfFile(join(dir, name));
    } catch {
      metadata = "";
    }
    if (!referencesScope(`${plan}\n${task}\n${metadata}`, scope, sessionCwd)) continue;
    const objective = firstHeading(plan) ?? firstHeading(task);
    if (!objective) continue;
    const done = (task.match(/^\s*[-*]\s+\[[xX]\]/gm) ?? []).length;
    const open = (task.match(/^\s*[-*]\s+\[[ /]\]/gm) ?? []).length;
    const total = done + open;
    const times = ["implementation_plan.md", "task.md"]
      .map((name) => join(dir, name))
      .filter(isFile)
      .map((path) => statSync(path));
    const started = Math.min(...times.map((stat) => stat.birthtimeMs || stat.mtimeMs));
    const updated = Math.max(...times.map((stat) => stat.mtimeMs));
    candidates.push({
      provider: "antigravity",
      objective,
      providerStatus: total > 0 ? `${done}/${total} tasks done` : "plan only",
      status: total > 0 && open === 0 ? "complete" : "paused",
      usedSeconds:
        Number.isFinite(started) && updated > started ? (updated - started) / 1000 : undefined,
      timeIsEstimate: true,
      cwd: scope,
      updatedMs: updated,
      threadId: basename(dir),
      transcriptPath: dir,
    });
  }
  return candidates.sort((a, b) => b.updatedMs - a.updatedMs);
}

function grokGroupCwd(dir: string, name: string): string | undefined {
  const recorded = readText(join(dir, ".cwd"));
  if (recorded) return recorded;
  try {
    return decodeURIComponent(name);
  } catch {
    return undefined;
  }
}

export function grokGoals(sessionCwd: string): GoalCandidate[] {
  const root = join(grokHome(), "sessions");
  if (!isDirectory(root)) return [];
  const candidates: GoalCandidate[] = [];
  for (const group of readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    const groupDir = join(root, group.name);
    const cwd = grokGroupCwd(groupDir, group.name);
    if (!cwd || !inSessionScope(cwd, sessionCwd)) continue;
    for (const session of readdirSync(groupDir, { withFileTypes: true })) {
      if (!session.isDirectory()) continue;
      const dir = join(groupDir, session.name);
      const statePath = join(dir, "goal", "state.json");
      const state = asRecord(readJson(statePath));
      const objective = asString(state?.objective)?.trim();
      if (!state || !objective) continue;
      const providerStatus = asString(state.status) ?? "unknown";
      const elapsedMs = asNumber(state.elapsed_ms);
      const updates = join(dir, "updates.jsonl");
      let updatedMs = 0;
      try {
        updatedMs = statSync(statePath).mtimeMs;
      } catch {}
      candidates.push({
        provider: "grok",
        objective,
        providerStatus,
        status: importedStatus(providerStatus),
        usedSeconds: elapsedMs === undefined ? undefined : elapsedMs / 1000,
        timeIsEstimate: false,
        cwd,
        updatedMs,
        threadId: session.name,
        goalId: asString(state.goal_id),
        transcriptPath: isFile(updates) ? updates : dir,
      });
    }
  }
  return candidates.sort((a, b) => b.updatedMs - a.updatedMs);
}
