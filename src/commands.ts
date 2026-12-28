import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingChoice = (typeof THINKING_LEVELS)[number];
const EFFORT_ALIASES: Record<string, ThinkingChoice> = { none: "off" };
const EFFORT_CHOICES = [...THINKING_LEVELS, ...Object.keys(EFFORT_ALIASES)];

function thinkingChoice(value: string): ThinkingChoice | undefined {
  if ((THINKING_LEVELS as readonly string[]).includes(value)) return value as ThinkingChoice;
  return EFFORT_ALIASES[value];
}

export function registerParityCommands(pi: ExtensionAPI): void {
  pi.registerCommand("exit", {
    description: "Exit Pi",
    handler: async (_args, ctx) => {
      ctx.shutdown();
    },
  });

  for (const name of ["clear", "reset"]) {
    pi.registerCommand(name, {
      description: "Start a fresh session",
      handler: async (_args, ctx) => {
        await ctx.newSession();
      },
    });
  }

  pi.registerCommand("rename", {
    description: "Name the current session",
    handler: async (args, ctx) => {
      const name = (args || "").trim();
      if (!name) {
        const current = pi.getSessionName();
        ctx.ui.notify(
          current ? `Session name: ${current}. Usage: /rename <name>` : "Usage: /rename <name>",
          "info",
        );
        return;
      }
      pi.setSessionName(name);
      ctx.ui.notify(`Session renamed to ${name}`, "info");
    },
  });

  pi.registerCommand("branch", {
    description: "Copy the conversation so far into a new session",
    handler: async (_args, ctx) => {
      const leafId = ctx.sessionManager.getLeafId();
      const hasMessages = ctx.sessionManager.getBranch().some((entry) => entry.type === "message");
      if (!leafId || !hasMessages) {
        ctx.ui.notify("Nothing to branch yet", "info");
        return;
      }
      await ctx.fork(leafId, { position: "at" });
    },
  });

  pi.registerCommand("effort", {
    description: `Show or set the thinking level (${THINKING_LEVELS.join(", ")}; none means off)`,
    getArgumentCompletions: (prefix: string) =>
      EFFORT_CHOICES.filter((level) => level.startsWith(prefix)).map((level) => ({
        value: level,
        label: level,
      })),
    handler: async (args, ctx) => {
      const input = (args || "").trim().toLowerCase();
      const usage = `Usage: /effort <${EFFORT_CHOICES.join("|")}>`;
      if (!input || input === "status") {
        ctx.ui.notify(`Thinking level: ${pi.getThinkingLevel()}. ${usage}`, "info");
        return;
      }
      const level = thinkingChoice(input);
      if (!level) {
        ctx.ui.notify(`Unknown level ${input}. ${usage}`, "warning");
        return;
      }
      pi.setThinkingLevel(level);
      ctx.ui.notify(`Thinking level: ${pi.getThinkingLevel()}`, "info");
    },
  });
}
