import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingChoice = (typeof THINKING_LEVELS)[number];

function isThinkingChoice(value: string): value is ThinkingChoice {
  return (THINKING_LEVELS as readonly string[]).includes(value);
}

export function registerParityCommands(pi: ExtensionAPI): void {
  pi.registerCommand("exit", {
    description: "Gracefully exit Pi",
    handler: async (_args, ctx) => {
      ctx.shutdown();
    },
  });

  pi.registerCommand("clear", {
    description: "Clear the session and start fresh",
    handler: async (_args, ctx) => {
      await ctx.newSession();
    },
  });

  pi.registerCommand("reasoning", {
    description: "Set the thinking level (off, minimal, low, medium, high, xhigh, max)",
    getArgumentCompletions: (prefix: string) =>
      THINKING_LEVELS.filter((level) => level.startsWith(prefix)).map((level) => ({
        value: level,
        label: level,
      })),
    handler: async (args, ctx) => {
      const level = (args || "").trim().toLowerCase();
      if (!isThinkingChoice(level)) {
        ctx.ui.notify(
          `Current: ${ctx.thinkingLevel || "off"}. Usage: /reasoning <${THINKING_LEVELS.join("|")}>`,
          "info",
        );
        return;
      }
      pi.setThinkingLevel(level);
    },
  });
}
