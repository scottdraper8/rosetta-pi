import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessId, HookHandler, Scope } from "./harnesses/types.js";
import { agentDir } from "./pi.js";
import { asRecord, realOrResolved } from "./shared.js";

export type ImportKind = "skill" | "command" | "rule" | "agent" | "hook";

/** Something rosetta can load from another harness, as `/rosetta imports` lists it. */
export interface ImportItem {
  key: string;
  kind: ImportKind;
  harness: HarnessId;
  name: string;
  path: string;
  scope: Scope;
  bundled: boolean;
  /** Why the item does not load even when it is on, such as a project that is not trusted. */
  held?: string;
  /** More about the item than its name says, such as a hook's whole command. */
  detail?: string;
}

export interface Selection {
  /** Whether provider-bundled items load when the user has not set them one by one. */
  bundled: boolean;
  on(key: string, bundled: boolean): boolean;
  /** The user's own setting for the item, if any. */
  set(key: string): boolean | undefined;
}

export const skillKey = (path: string) => `skill:${realOrResolved(path)}`;
export const commandKey = (path: string) => `command:${realOrResolved(path)}`;
export const ruleKey = (path: string) => `rule:${realOrResolved(path)}`;
export const agentKey = (path: string) => `agent:${realOrResolved(path)}`;

export function hookKey(handler: HookHandler): string {
  const digest = createHash("sha256")
    .update(`${handler.nativeEvent}\0${handler.matcher ?? ""}\0${handler.identity}`)
    .digest("hex")
    .slice(0, 16);
  return `hook:${handler.harness}:${realOrResolved(handler.source)}#${digest}`;
}

function storePath(): string {
  return join(agentDir(), "rosetta", "imports.json");
}

interface Store {
  bundled?: boolean;
  items: Record<string, boolean>;
}

function readStore(): Store {
  let data: Record<string, unknown> | undefined;
  try {
    data = asRecord(JSON.parse(readFileSync(storePath(), "utf8")));
  } catch {}
  const items: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(asRecord(data?.items) ?? {}))
    if (typeof value === "boolean") items[key] = value;
  return typeof data?.bundled === "boolean" ? { bundled: data.bundled, items } : { items };
}

function writeStore(store: Store): void {
  const dir = join(agentDir(), "rosetta");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = storePath();
  const temp = `${path}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export function readSelection(): Selection {
  const store = readStore();
  const bundled = store.bundled ?? false;
  return {
    bundled,
    on: (key, isBundled) => store.items[key] ?? (isBundled ? bundled : true),
    set: (key) => store.items[key],
  };
}

/** Saves the user's setting for one item; a setting equal to the item's default is dropped. */
export function saveItem(key: string, on: boolean, isBundled: boolean): void {
  const store = readStore();
  const fallback = isBundled ? (store.bundled ?? false) : true;
  if (on === fallback) delete store.items[key];
  else store.items[key] = on;
  writeStore(store);
}

export function saveBundled(on: boolean): void {
  const store = readStore();
  writeStore({ ...store, bundled: on });
}
