import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestEnv } from "./env.ts";
import { reply, startSession, type TestSession, toolTurn } from "./session.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** pi-subagentura's extension entry, as its package manifest names it for Pi. */
export function subagenturaExtension(): string {
  const dir = join(ROOT, "node_modules", "pi-subagentura");
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    pi: { extensions: string[] };
  };
  const [entry] = manifest.pi.extensions;
  if (!entry) throw new Error("pi-subagentura names no Pi extension");
  return resolve(dir, entry);
}

/** Rosetta's extension entry, as its package manifest names it for Pi. */
export function rosettaExtension(): string {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    pi: { extensions: string[] };
  };
  const [entry] = manifest.pi.extensions;
  if (!entry) throw new Error("rosetta names no Pi extension");
  return resolve(ROOT, entry);
}

/** The named agents pi-subagentura's /subagentura-agents command lists, by name. */
export async function listedAgents(session: TestSession): Promise<Map<string, string>> {
  const before = session.notifications.length;
  await session.prompt("/subagentura-agents");
  const [message] = session.notifications.slice(before);
  if (message === undefined) throw new Error("/subagentura-agents notified nothing");
  const agents = new Map<string, string>();
  if (message === "No named agents available.") return agents;
  for (const line of message.split("\n")) {
    const split = line.indexOf(": ");
    agents.set(line.slice(0, split), line.slice(split + 2));
  }
  return agents;
}

export interface Launch {
  /** What /subagentura-agents listed before the launch. */
  listed: Map<string, string>;
  isError: boolean;
  text: string;
  /** The subagent's first model request: its system prompt, tools and reasoning level. */
  systemPrompt: string;
  tools: string[];
  reasoning: string | undefined;
}

/**
 * Starts a Pi session with the installed pi-subagentura and rosetta, has the scripted model launch
 * the named agent with subagent_isolated, and returns what the subagent's model request carried.
 */
export async function launchAgent(env: TestEnv, cwd: string, name: string): Promise<Launch> {
  const session = await startSession({
    env,
    cwd,
    confirm: true,
    tools: ["read", "bash", "edit", "write", "subagent_isolated"],
    extensionPaths: [subagenturaExtension()],
    fauxModels: [{ id: "faux-1", reasoning: true }],
    responses: [
      toolTurn("subagent_isolated", { agent: name, task: "do the job", async: false }),
      reply("child done"),
      reply("parent done"),
    ],
  });
  const listed = await listedAgents(session);
  await session.prompt("go");
  await session.end();
  const [result] = session.observed.toolResults;
  const child = listed.has(name) && result && !result.isError ? 1 : -1;
  return {
    listed,
    isError: result?.isError ?? true,
    text: result?.text ?? "",
    systemPrompt: session.observed.systemPrompts[child] ?? "",
    tools: session.observed.requestTools[child]?.map((tool) => tool.name) ?? [],
    reasoning: session.observed.requestReasoning[child],
  };
}
