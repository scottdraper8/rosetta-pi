import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  asNumber,
  asRecord,
  asString,
  errorMessage,
  forEachLine,
  isDirectory,
  isFile,
  mtimeMs,
  previewLine,
} from "./shared.js";

export type SessionProvider = "codex" | "claude" | "antigravity";

const WIDGET = "rosetta";
const LIST_CAP = 20;
const MAX_TURNS = 40;
const MAX_CHARS = 8000;
const CODEX_TEXT = new Set(["input_text", "output_text", "text"]);
const TOOL_TYPES = new Set([
  "tool_use",
  "tool_result",
  "function_call",
  "custom_tool_call",
  "function_call_output",
  "custom_tool_call_output",
  "functionCall",
  "functionResponse",
]);
const EMPTY_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export interface Turn {
  role: "user" | "assistant";
  text: string;
  timestamp: number;
}

export interface Transcript {
  turns: Turn[];
  seen: number;
  cwd?: string | undefined;
  id?: string | undefined;
  skippedLarge: number;
}

interface ListedSession {
  provider: SessionProvider;
  id: string;
  cwd: string;
  updatedMs: number;
  title: string;
  path?: string | undefined;
}

interface ImportSource {
  api: "openai-responses" | "anthropic-messages" | "google-generative-ai";
  provider: "openai" | "anthropic" | "google";
  model: string;
}

export function codexHome(): string {
  const env = process.env.CODEX_HOME?.trim();
  return env ? resolve(env) : join(homedir(), ".codex");
}

export function claudeProjectsDir(): string {
  return join(homedir(), ".claude", "projects");
}

export function antigravityCliBrainDir(): string {
  return join(homedir(), ".gemini", "antigravity-cli", "brain");
}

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

export async function withReadonlyDb<T>(path: string, fn: (db: DatabaseSync) => T): Promise<T> {
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export interface CodexThread {
  cwd?: string | undefined;
  rolloutPath?: string | undefined;
  model?: string | undefined;
}

export async function lookupCodexThread(id: string): Promise<CodexThread | undefined> {
  const statePath = join(codexHome(), "state_5.sqlite");
  if (!isFile(statePath)) return undefined;
  return withReadonlyDb(statePath, (db) => {
    const row = asRecord(
      db.prepare("SELECT cwd, rollout_path, model FROM threads WHERE id = ?").get(id),
    );
    if (!row) return undefined;
    return {
      cwd: asString(row.cwd),
      rolloutPath: asString(row.rollout_path),
      model: asString(row.model),
    };
  });
}

function textFromBlocks(
  content: unknown,
  textTypes: Set<string> | null,
): { text: string; sawTool: boolean } {
  if (typeof content === "string") return { text: content, sawTool: false };
  if (!Array.isArray(content)) return { text: "", sawTool: false };
  const parts: string[] = [];
  let sawTool = false;
  for (const block of content) {
    const rec = asRecord(block);
    if (!rec) continue;
    const type = asString(rec.type) ?? "";
    if (TOOL_TYPES.has(type) || rec.functionCall || rec.functionResponse) {
      sawTool = true;
      continue;
    }
    if (typeof rec.text !== "string") continue;
    if (textTypes === null || textTypes.has(type) || (!type && textTypes.has("text")))
      parts.push(rec.text);
  }
  return { text: parts.join("\n"), sawTool };
}

class TurnBuffer {
  private turns: Turn[] = [];
  seen = 0;
  private pendingTool = false;

  push(role: "user" | "assistant", text: string, timestamp: number): void {
    let body = text;
    if (body.length > MAX_CHARS) body = body.slice(0, MAX_CHARS);
    if (this.pendingTool) {
      body = body.trim() ? `${body}\n[tool call omitted]` : "[tool call omitted]";
      this.pendingTool = false;
    }
    if (!body.trim()) return;
    this.seen += 1;
    this.turns.push({ role, text: body, timestamp });
    if (this.turns.length > MAX_TURNS) this.turns.shift();
  }

  noteTool(): void {
    this.pendingTool = true;
  }

  finish(): Turn[] {
    if (this.pendingTool) {
      const last = this.turns.at(-1);
      if (last && !last.text.includes("[tool call omitted]"))
        last.text = `${last.text}\n[tool call omitted]`;
    }
    return this.turns;
  }
}

function recordTypes(line: string): {
  record?: string | undefined;
  payload?: string | undefined;
} {
  const matcher = /"type"\s*:\s*"([^"]+)"/g;
  return { record: matcher.exec(line)?.[1], payload: matcher.exec(line)?.[1] };
}

function timeMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function asRole(value: unknown): "user" | "assistant" | undefined {
  if (value === "user") return "user";
  if (value === "assistant" || value === "model") return "assistant";
  return undefined;
}

export async function readCodexRollout(path: string): Promise<Transcript> {
  const buffer = new TurnBuffer();
  let cwd: string | undefined;
  let id: string | undefined;
  const skippedLarge = await forEachLine(path, (line) => {
    if (!line) return;
    const { record, payload } = recordTypes(line);
    if (record === "session_meta") {
      try {
        const meta = asRecord(asRecord(JSON.parse(line))?.payload);
        cwd = asString(meta?.cwd) ?? cwd;
        id = asString(meta?.id) ?? asString(meta?.session_id) ?? id;
      } catch {
        return;
      }
      return;
    }
    if (record !== "response_item") return;
    if (payload === "reasoning" || payload === "configuration_update") return;
    if (payload && TOOL_TYPES.has(payload)) {
      buffer.noteTool();
      return;
    }
    if (payload !== "message") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const item = asRecord(asRecord(parsed)?.payload);
    const role = asRole(item?.role);
    if (!item || !role) return;
    const extracted = textFromBlocks(item.content, CODEX_TEXT);
    if (extracted.sawTool) buffer.noteTool();
    if (extracted.text.trim())
      buffer.push(role, extracted.text, timeMs(asRecord(parsed)?.timestamp));
  });
  return { turns: buffer.finish(), seen: buffer.seen, cwd, id, skippedLarge };
}

export async function readClaudeTranscript(path: string): Promise<Transcript> {
  const buffer = new TurnBuffer();
  let cwd: string | undefined;
  let id: string | undefined;
  const skippedLarge = await forEachLine(path, (line) => {
    if (!line) return;
    const { record } = recordTypes(line);
    if (record !== "user" && record !== "assistant") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const rec = asRecord(parsed);
    if (!rec || rec.isSidechain === true || rec.isMeta === true) return;
    cwd = asString(rec.cwd) ?? cwd;
    id = asString(rec.sessionId) ?? id;
    const message = asRecord(rec.message);
    const role = asRole(message?.role);
    if (!role) return;
    const extracted = textFromBlocks(message?.content, new Set(["text"]));
    if (extracted.sawTool) buffer.noteTool();
    if (extracted.text.trim()) buffer.push(role, extracted.text, timeMs(rec.timestamp));
  });
  return { turns: buffer.finish(), seen: buffer.seen, cwd, id, skippedLarge };
}

export async function readAntigravityTranscript(path: string): Promise<Transcript> {
  const buffer = new TurnBuffer();
  let cwd: string | undefined;
  const skippedLarge = await forEachLine(path, (line) => {
    if (!line.trim()) return;
    let rec: Record<string, unknown> | undefined;
    try {
      rec = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (!rec) return;
    cwd = asString(rec.cwd) ?? asString(rec.workspace) ?? asString(rec.workingDirectory) ?? cwd;
    const message = asRecord(rec.message) ?? asRecord(rec.content) ?? rec;
    const role = asRole(message.role) ?? asRole(rec.role) ?? asRole(rec.type);
    if (!role) {
      if (rec.functionCall || rec.functionResponse || TOOL_TYPES.has(asString(rec.type) ?? ""))
        buffer.noteTool();
      return;
    }
    const content = message.parts ?? message.content ?? message.text;
    const extracted = textFromBlocks(content, null);
    if (extracted.sawTool) buffer.noteTool();
    if (extracted.text.trim())
      buffer.push(role, extracted.text, timeMs(rec.timestamp ?? rec.createTime ?? rec.time));
  });
  return { turns: buffer.finish(), seen: buffer.seen, cwd, skippedLarge };
}

export function antigravityTranscriptPath(conversationId: string): string | undefined {
  const path = join(
    antigravityCliBrainDir(),
    conversationId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  return isFile(path) ? path : undefined;
}

function readSessionIndex(): Array<{ id: string; title: string; updatedMs: number }> {
  const indexPath = join(codexHome(), "session_index.jsonl");
  if (!isFile(indexPath)) return [];
  const rows: Array<{ id: string; title: string; updatedMs: number }> = [];
  for (const line of readFileSync(indexPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = asRecord(JSON.parse(line));
      const id = asString(rec?.id);
      if (!id) continue;
      const updated = asString(rec?.updated_at);
      rows.push({
        id,
        title: asString(rec?.thread_name) ?? "",
        updatedMs: updated ? Date.parse(updated) : 0,
      });
    } catch {}
  }
  return rows.sort((a, b) => b.updatedMs - a.updatedMs);
}

async function listCodexSessions(limit: number): Promise<ListedSession[]> {
  const statePath = join(codexHome(), "state_5.sqlite");
  if (!isFile(statePath)) {
    return readSessionIndex()
      .slice(0, limit)
      .map((row) => ({
        provider: "codex",
        id: row.id,
        cwd: "unknown",
        updatedMs: row.updatedMs,
        title: row.title || "(no title)",
      }));
  }
  return withReadonlyDb(statePath, (db) =>
    db
      .prepare(
        "SELECT id, cwd, rollout_path, substr(title, 1, 160) AS title, updated_at_ms FROM threads ORDER BY updated_at_ms DESC LIMIT ?",
      )
      .all(limit)
      .map((value) => {
        const row = asRecord(value);
        return {
          provider: "codex" as const,
          id: asString(row?.id) ?? "unknown",
          cwd: asString(row?.cwd) ?? "unknown",
          updatedMs: asNumber(row?.updated_at_ms) ?? 0,
          title: asString(row?.title) || "(no title)",
          path: asString(row?.rollout_path),
        };
      }),
  );
}

async function readClaudeHead(
  path: string,
): Promise<{ cwd?: string | undefined; title?: string | undefined }> {
  let cwd: string | undefined;
  let title: string | undefined;
  await forEachLine(path, (line) => {
    if (!line) return;
    let rec: Record<string, unknown> | undefined;
    try {
      rec = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (!rec) return;
    if (!cwd && typeof rec.cwd === "string") cwd = rec.cwd;
    if (!title && rec.type === "user" && rec.isMeta !== true && rec.isSidechain !== true) {
      const extracted = textFromBlocks(asRecord(rec.message)?.content, new Set(["text"]));
      if (extracted.text.trim() && !extracted.text.includes("<command-name>"))
        title = previewLine(extracted.text);
    }
    if (cwd && title) return false;
  });
  return { cwd, title };
}

export function claudeTranscriptFiles(): Array<{ path: string; mtime: number }> {
  const root = claudeProjectsDir();
  if (!isDirectory(root)) return [];
  const files: Array<{ path: string; mtime: number }> = [];
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const dirPath = join(root, dir.name);
    try {
      for (const file of readdirSync(dirPath, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const path = join(dirPath, file.name);
        files.push({ path, mtime: mtimeMs(path) });
      }
    } catch {}
  }
  return files.sort((a, b) => b.mtime - a.mtime);
}

async function listClaudeSessions(limit: number): Promise<ListedSession[]> {
  const listed: ListedSession[] = [];
  for (const file of claudeTranscriptFiles().slice(0, limit)) {
    const head = await readClaudeHead(file.path);
    listed.push({
      provider: "claude",
      id: basename(file.path, ".jsonl"),
      cwd: head.cwd ?? "unknown",
      updatedMs: file.mtime,
      title: head.title || "(no title)",
      path: file.path,
    });
  }
  return listed;
}

async function listAntigravitySessions(limit: number): Promise<ListedSession[]> {
  const root = antigravityCliBrainDir();
  if (!isDirectory(root)) return [];
  const listed: ListedSession[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = antigravityTranscriptPath(entry.name);
    if (!path) continue;
    listed.push({
      provider: "antigravity",
      id: entry.name,
      cwd: "unknown",
      updatedMs: mtimeMs(path),
      title: "(antigravity conversation)",
      path,
    });
  }
  return listed.sort((a, b) => b.updatedMs - a.updatedMs).slice(0, limit);
}

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "unknown";
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function resolveJsonl(token: string, cwd: string): string {
  const path = isAbsolute(token) ? token : resolve(cwd, token);
  if (!isFile(path)) throw new Error(`Session file not found: ${path}`);
  return path;
}

export interface ResolvedTranscript {
  provider: SessionProvider;
  id: string;
  path: string;
  cwd?: string | undefined;
  model?: string | undefined;
}

export async function resolveTranscript(
  provider: SessionProvider,
  token: string,
  cwd: string,
): Promise<ResolvedTranscript> {
  if (token.endsWith(".jsonl")) {
    const path = resolveJsonl(token, cwd);
    return { provider, id: basename(path, ".jsonl"), path };
  }
  if (provider === "codex") {
    const thread = await lookupCodexThread(token);
    if (!thread?.rolloutPath)
      throw new Error(`No Codex thread matches ${token}. Pass a rollout .jsonl path instead.`);
    if (!isFile(thread.rolloutPath))
      throw new Error(`The Codex rollout is missing: ${thread.rolloutPath}`);
    return { provider, id: token, path: thread.rolloutPath, cwd: thread.cwd, model: thread.model };
  }
  if (provider === "claude") {
    const match = claudeTranscriptFiles().find((file) => basename(file.path, ".jsonl") === token);
    if (!match) throw new Error(`No Claude session matches ${token}.`);
    return { provider, id: token, path: match.path };
  }
  const path = antigravityTranscriptPath(token);
  if (!path) throw new Error(`No Antigravity CLI transcript matches ${token}.`);
  return { provider, id: token, path };
}

export async function readTranscript(resolved: ResolvedTranscript): Promise<Transcript> {
  if (resolved.provider === "codex") return readCodexRollout(resolved.path);
  if (resolved.provider === "claude") return readClaudeTranscript(resolved.path);
  return readAntigravityTranscript(resolved.path);
}

function importSource(resolved: ResolvedTranscript): ImportSource {
  if (resolved.provider === "codex")
    return { api: "openai-responses", provider: "openai", model: resolved.model || "codex" };
  if (resolved.provider === "claude")
    return { api: "anthropic-messages", provider: "anthropic", model: "claude" };
  return { api: "google-generative-ai", provider: "google", model: "antigravity" };
}

function withImportNote(turns: Turn[], note: string): Turn[] {
  const first = turns[0];
  if (!first) return [{ role: "user", text: note, timestamp: Date.now() }];
  if (first.role === "user")
    return [{ ...first, text: `${note}\n\n${first.text}` }, ...turns.slice(1)];
  return [{ role: "user", text: note, timestamp: first.timestamp }, ...turns];
}

function ensureEndsWithAssistant(turns: Turn[]): Turn[] {
  const last = turns.at(-1);
  if (!last || last.role === "assistant") return turns;
  return [
    ...turns,
    {
      role: "assistant",
      text: "[import] History ends here. Older turns and tool output were omitted. Waiting for the next instruction.",
      timestamp: Date.now(),
    },
  ];
}

function appendTurns(sm: SessionManager, turns: Turn[], source: ImportSource): void {
  for (const turn of turns) {
    if (turn.role === "user") {
      sm.appendMessage({
        role: "user",
        content: [{ type: "text", text: turn.text }],
        timestamp: turn.timestamp,
      });
      continue;
    }
    sm.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: turn.text }],
      api: source.api,
      provider: source.provider,
      model: source.model,
      usage: EMPTY_USAGE,
      stopReason: "stop",
      timestamp: turn.timestamp,
    } as Parameters<SessionManager["appendMessage"]>[0]);
  }
}

export function importNote(
  resolved: ResolvedTranscript,
  transcript: Transcript,
  extra: string[] = [],
): string {
  const cwd = transcript.cwd || resolved.cwd || "unknown";
  return [
    `Imported ${resolved.provider} session ${resolved.id}.`,
    `Source cwd: ${cwd}.`,
    `Imported ${transcript.turns.length} of ${transcript.seen} text turns. Tool calls and tool results were omitted.`,
    `The full history is at ${resolved.path}; search it when a detail is missing.`,
    ...extra,
    "This is prior history, not a new request.",
  ].join("\n");
}

export async function openImportedSession(
  ctx: ExtensionCommandContext,
  resolved: ResolvedTranscript,
  transcript: Transcript,
  options: {
    extraNote?: string[];
    onCreated?: (sessionId: string) => string | undefined;
    notice?: string;
  } = {},
): Promise<string | undefined> {
  const history = ensureEndsWithAssistant(
    withImportNote(transcript.turns, importNote(resolved, transcript, options.extraNote)),
  );
  const cwd = transcript.cwd || resolved.cwd;
  const source = importSource(resolved);
  let createdId: string | undefined;
  let createdWarning: string | undefined;
  await ctx.waitForIdle();
  const result = await ctx.newSession({
    setup: async (sm) => {
      createdId = sm.getSessionId();
      createdWarning = options.onCreated?.(createdId);
      sm.appendSessionInfo(`${resolved.provider} ${resolved.id.slice(0, 8)}`);
      appendTurns(sm, history, source);
    },
    withSession: async (next) => {
      const lines = [
        options.notice ??
          `Imported ${resolved.provider} ${resolved.id}: ${transcript.turns.length} turns.`,
      ];
      if (createdWarning) lines.push(createdWarning);
      const mismatch = !!cwd && next.cwd !== cwd;
      if (mismatch)
        lines.push(
          `This session runs in ${next.cwd}. The source ran in ${cwd}; restart Pi there if the work belongs there.`,
        );
      next.ui.notify(lines.join(" "), mismatch || createdWarning ? "warning" : "info");
    },
  });
  if (result.cancelled) {
    ctx.ui.notify("New session was cancelled. Nothing was switched.", "warning");
    return undefined;
  }
  return createdId;
}

const SESSION_HELP = [
  "/import-session list [codex|claude|antigravity] lists recent sessions: provider, time, id, cwd, title.",
  "/import-session load <codex|claude|antigravity> <id-or-jsonl-path> opens a new Pi session with the last 40 text turns.",
  "Each turn is capped at 8000 characters. Tool calls and results become [tool call omitted].",
  "Antigravity support reads Antigravity CLI transcripts; their format is undocumented, so import is best-effort.",
];

function commandParts(args: string): { name: string; rest: string } {
  const trimmed = args.trim();
  if (!trimmed) return { name: "", rest: "" };
  const splitAt = trimmed.search(/\s/);
  if (splitAt === -1) return { name: trimmed.toLowerCase(), rest: "" };
  return { name: trimmed.slice(0, splitAt).toLowerCase(), rest: trimmed.slice(splitAt + 1).trim() };
}

function isProvider(value: string): value is SessionProvider {
  return value === "codex" || value === "claude" || value === "antigravity";
}

async function handleImportSession(args: string, ctx: ExtensionCommandContext): Promise<void> {
  const { name, rest } = commandParts(args);
  if (!name || name === "list") {
    const filter = commandParts(rest).name;
    if (filter && !isProvider(filter))
      throw new Error("Usage: /import-session list [codex|claude|antigravity]");
    const sessions: ListedSession[] = [];
    const add = async (provider: SessionProvider, load: () => Promise<ListedSession[]>) => {
      if (filter && filter !== provider) return;
      try {
        sessions.push(...(await load()));
      } catch (error) {
        ctx.ui.notify(`${provider} sessions unavailable: ${errorMessage(error)}`, "warning");
      }
    };
    await add("codex", () => listCodexSessions(LIST_CAP));
    await add("claude", () => listClaudeSessions(LIST_CAP));
    await add("antigravity", () => listAntigravitySessions(LIST_CAP));
    sessions.sort((a, b) => b.updatedMs - a.updatedMs);
    const shown = sessions.slice(0, LIST_CAP);
    ctx.ui.setWidget(
      WIDGET,
      shown.length
        ? shown.map(
            (s) =>
              `${s.provider}  ${formatTime(s.updatedMs)}  ${s.id}  ${s.cwd}  ${previewLine(s.title, 60)}`,
          )
        : ["No sessions."],
    );
    ctx.ui.notify(`Listed ${shown.length} sessions.`, "info");
    return;
  }
  if (name === "help") {
    ctx.ui.setWidget(WIDGET, SESSION_HELP);
    return;
  }
  if (name !== "load") throw new Error("Usage: /import-session list|load|help");
  const { name: provider, rest: token } = commandParts(rest);
  if (!isProvider(provider) || !token)
    throw new Error("Usage: /import-session load <codex|claude|antigravity> <id-or-path>");
  ctx.ui.notify(`Reading ${provider} session…`, "info");
  const resolved = await resolveTranscript(provider, token, ctx.cwd);
  const transcript = await readTranscript(resolved);
  if (transcript.turns.length === 0)
    throw new Error("No user or assistant text turns were found. The session was not switched.");
  await openImportedSession(ctx, resolved, transcript);
}

export function registerSessionImport(pi: ExtensionAPI): void {
  pi.registerCommand("import-session", {
    description:
      "List or import a Codex, Claude Code, or Antigravity session into a new Pi session",
    getArgumentCompletions: (prefix: string) => {
      const options = [
        "list",
        "list codex",
        "list claude",
        "list antigravity",
        "load codex",
        "load claude",
        "load antigravity",
        "help",
      ];
      const items = options
        .filter((option) => option.startsWith(prefix))
        .map((value) => ({ value, label: value }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      try {
        await handleImportSession(args, ctx);
      } catch (error) {
        try {
          ctx.ui.notify(errorMessage(error), "error");
        } catch {
          console.error(`rosetta: ${errorMessage(error)}`);
        }
      }
    },
  });

  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setWidget(WIDGET, undefined);
  });
}
