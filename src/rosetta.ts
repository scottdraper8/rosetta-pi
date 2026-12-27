import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AgentsState, registerAgents } from "./agents.js";
import { registerParityCommands } from "./commands.js";
import { registerGoals } from "./goals/index.js";
import type { RegisterRosetta } from "./harnesses/types.js";
import { type HookEngine, registerHooks } from "./hooks/engine.js";
import { PI_FLOOR, piModuleVersion, supportsPi } from "./pi.js";
import { displayPath, errorMessage } from "./shared.js";
import { registerSources, type SourcesState } from "./sources.js";
import { readTrust, saveTrust } from "./trust.js";

const MAX_LISTED = 12;

export const registerRosetta: RegisterRosetta = (pi, harnesses) => {
  const version = piModuleVersion();
  if (!supportsPi(version)) {
    pi.on("session_start", (_event, ctx) => {
      ctx.ui.notify(
        `rosetta needs Pi ${PI_FLOOR} or later and is not running on Pi ${version}.`,
        "warning",
      );
    });
    return;
  }
  registerParityCommands(pi);
  let hooks: HookEngine | undefined;
  let sources: SourcesState | undefined;
  let agents: AgentsState | undefined;

  const askTrust = async (ctx: ExtensionContext) => {
    if (!ctx.hasUI || readTrust(ctx.cwd).state !== "undecided") return;
    const labels = new Map(harnesses.map((harness) => [harness.id, harness.label]));
    const items = [
      ...(hooks?.withheld(ctx) ?? []).map(
        (handler) =>
          `${labels.get(handler.harness) ?? handler.harness} ${handler.nativeEvent} hook: ${handler.command} (${displayPath(handler.source)})`,
      ),
      ...(sources?.withheld(ctx) ?? []),
      ...(agents?.withheld(ctx) ?? []),
    ];
    if (items.length === 0) return;
    const listed = items.slice(0, MAX_LISTED);
    if (items.length > listed.length) listed.push(`… and ${items.length - listed.length} more`);
    const trusted = await ctx.ui.confirm(
      "Trust this project for other harnesses' hooks, skills, commands, and agents?",
      [
        `${displayPath(readTrust(ctx.cwd).key)} has project files from other agent harnesses that run commands or add instructions:`,
        "",
        ...listed.map((item) => `- ${item}`),
        "",
        "Your answer is saved for this repository; /rosetta trust and /rosetta untrust change it.",
      ].join("\n"),
    );
    saveTrust(ctx.cwd, trusted);
  };

  pi.on("session_start", async (_event, ctx) => {
    try {
      await askTrust(ctx);
    } catch (error) {
      ctx.ui.notify(
        `rosetta could not record the trust decision: ${errorMessage(error)}`,
        "warning",
      );
    }
  });

  hooks = registerHooks(pi, harnesses);
  agents = registerAgents(pi, harnesses);
  sources = registerSources(pi, harnesses, hooks, agents);
  registerGoals(pi, harnesses);
};
