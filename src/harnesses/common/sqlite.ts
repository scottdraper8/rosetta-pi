import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ParseResult } from "../types.js";

/** Read-only queries on an open database. */
export interface ReadonlyDb {
  all(sql: string, ...params: SQLInputValue[]): Record<string, unknown>[];
  get(sql: string, ...params: SQLInputValue[]): Record<string, unknown> | undefined;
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

function wrap(db: DatabaseSync): ReadonlyDb {
  return {
    all: (sql, ...params) => db.prepare(sql).all(...params) as Record<string, unknown>[],
    get: (sql, ...params) => db.prepare(sql).get(...params) as Record<string, unknown> | undefined,
  };
}

/** Opens `path` read-only, runs `read`, and closes it; any failure is returned, never thrown. */
export async function readSqlite<T>(
  path: string,
  read: (db: ReadonlyDb) => T,
): Promise<ParseResult<T>> {
  let db: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = await loadSqlite();
    db = new DatabaseSync(path, { readOnly: true });
    return { ok: true, value: read(wrap(db)) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      db?.close();
    } catch {}
  }
}
