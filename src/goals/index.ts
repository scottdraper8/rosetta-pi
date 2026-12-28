import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { GoalCandidate, Harness } from "../harnesses/types.js";
import { errorMessage, formatElapsed, previewLine } from "../shared.js";
import { findGoalCandidates, importedStatus, readPiGoal } from "./import.js";
import {
  createGoal,
  deleteGoal,
  elapsedSeconds,
  type Goal,
  type GoalStatus,
  heartbeat,
  label,
  type NewGoal,
  readGoal,
  recoverClock,
  stopClock,
  transition,
  writeGoal,
} from "./store.js";

export const GOAL_CHANNEL = "rosetta:goal";
export const GOAL_REQUEST_CHANNEL = "rosetta:goal:request";

export interface GoalSnapshot {
  status: GoalStatus;
  usedSeconds: number;
  activeSince: number | null;
}

const SECTION = "rosetta-goal";
const STATUS_KEY = "rosetta-goal";
const HEARTBEAT_MS = 60_000;
const MAX_IDLE_CONTINUATIONS = 3;
const MAX_AUTO_CONTINUATIONS = 25;
const COMPLETIONS = ["set", "pause", "resume", "cancel", "import"];

const goalParameters = Type.Object({
  action: Type.Union(
    [
      Type.Literal("get"),
      Type.Literal("set"),
      Type.Literal("pause"),
      Type.Literal("resume"),
      Type.Literal("complete"),
    ],
    {
      description:
        "get reads the goal; set replaces it; pause stops work when blocked; resume restarts a paused goal; complete marks it achieved",
    },
  ),
  objective: Type.Optional(
    Type.String({ description: "Required for set: one concrete, checkable objective" }),
  ),
  reason: Type.Optional(
    Type.String({
      description: "For pause or complete: what blocks the goal, or the evidence that it is met",
    }),
  ),
});

function describe(goal: Goal | null, harnesses: readonly Harness[]): string {
  if (!goal) return "No goal is set for this session.";
  const time = formatElapsed(elapsedSeconds(goal));
  const lines = [`Goal ${label(goal.status)} (${time}): ${goal.objective}`];
  if (goal.reason) lines.push(`Reason: ${goal.reason}`);
  if (goal.source.provider === "pi" && goal.source.threadId) {
    lines.push(`Imported from Pi session ${goal.source.threadId}, which holds its history.`);
  } else if (goal.source.provider !== "pi") {
    const provider = goal.source.provider;
    const from = harnesses.find((harness) => harness.id === provider)?.label ?? provider;
    lines.push(
      goal.source.transcriptPath
        ? `Imported from ${from}. Its history is at ${goal.source.transcriptPath}.`
        : `Imported from ${from}.`,
    );
  }
  return lines.join("\n");
}

function promptSection(goal: Goal): string {
  return [
    "This session has an active goal. Keep working until it is met; do not stop to ask for confirmation unless you are blocked.",
    "When the objective is met and verified, call the goal tool with action complete and give the evidence as the reason.",
    "If you cannot make progress without the user, call the goal tool with action pause and explain what is needed.",
    "Objective:",
    goal.objective.replaceAll("</rosetta-goal>", "< /rosetta-goal>"),
  ].join("\n");
}

function commandParts(args: string): { name: string; rest: string } {
  const trimmed = args.trim();
  if (!trimmed) return { name: "", rest: "" };
  const splitAt = trimmed.search(/\s/);
  if (splitAt === -1) return { name: trimmed.toLowerCase(), rest: "" };
  return { name: trimmed.slice(0, splitAt).toLowerCase(), rest: trimmed.slice(splitAt + 1).trim() };
}

function unwrapQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value[0] === '"' && value.endsWith('"')) || (value[0] === "'" && value.endsWith("'")))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

interface ImportOffer {
  summary: string;
  notes: string[];
  goal: Omit<NewGoal, "sessionId" | "cwd">;
  done: string;
  recheck?: () => void;
}

function candidateLine(candidate: GoalCandidate, harnesses: readonly Harness[]): string {
  const provider =
    harnesses.find((harness) => harness.id === candidate.harness)?.label ?? candidate.harness;
  const time =
    candidate.usedSeconds !== undefined
      ? `${candidate.timeIsEstimate ? "~" : ""}${formatElapsed(candidate.usedSeconds)}`
      : "time unknown";
  return `${provider}  ${candidate.providerStatus}  ${time}  ${previewLine(candidate.objective, 70)}`;
}

export function registerGoals(pi: ExtensionAPI, harnesses: readonly Harness[]): void {
  let sessionId = "";
  let goal: Goal | null = null;
  let lastCtx: ExtensionContext | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let productiveToolCalls = 0;
  let idleContinuations = 0;
  let autoContinuations = 0;
  let continuing = false;

  const resetContinuations = () => {
    productiveToolCalls = 0;
    idleContinuations = 0;
    autoContinuations = 0;
    continuing = false;
  };

  const snapshot = (): GoalSnapshot | null =>
    goal && {
      status: goal.status,
      usedSeconds: goal.usedSeconds,
      activeSince:
        goal.status === "active" && goal.activeSince ? Date.parse(goal.activeSince) : null,
    };

  const statusText = (): string | undefined => {
    if (!goal) return undefined;
    if (goal.status !== "active") return `goal ${label(goal.status)}`;
    return `goal active ${formatElapsed(elapsedSeconds(goal))}`;
  };

  const writeStatus = () => {
    try {
      lastCtx?.ui.setStatus(STATUS_KEY, statusText());
    } catch {}
  };

  const stopStatusClock = () => {
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = undefined;
  };

  const scheduleStatusClock = () => {
    stopStatusClock();
    if (goal?.status !== "active") return;
    const elapsed = elapsedSeconds(goal);
    const unitMs = elapsed >= 86_400 ? 60_000 : 1_000;
    const delay = Math.max(50, Math.ceil(unitMs - ((elapsed * 1000) % unitMs)));
    statusTimer = setTimeout(() => {
      writeStatus();
      scheduleStatusClock();
    }, delay);
    statusTimer.unref?.();
  };

  const publish = () => {
    pi.events.emit(GOAL_CHANNEL, snapshot());
    writeStatus();
    scheduleStatusClock();
  };

  const stopHeartbeat = () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  };

  const syncHeartbeat = () => {
    stopHeartbeat();
    if (goal?.status !== "active") return;
    heartbeatTimer = setInterval(() => {
      if (goal?.status !== "active") return stopHeartbeat();
      goal = heartbeat(goal);
      try {
        writeGoal(goal);
      } catch {}
    }, HEARTBEAT_MS);
    heartbeatTimer.unref?.();
  };

  const save = (next: Goal | null) => {
    goal = next;
    if (next) writeGoal(next);
    else if (sessionId) deleteGoal(sessionId);
    syncHeartbeat();
    publish();
  };

  const requireGoal = (): Goal => {
    if (!goal) throw new Error("No goal is set for this session. Use /goal set <objective>.");
    return goal;
  };

  const setObjective = (objective: string, cwd: string) => {
    save(createGoal({ sessionId, cwd, objective }));
  };

  // Print and JSON modes exit once the command returns, so without a UI the command waits for the turn.
  const startWork = async (text: string, ctx: ExtensionCommandContext) => {
    pi.sendMessage(
      { customType: "rosetta-goal", content: text, display: true },
      { triggerTurn: true, deliverAs: "followUp" },
    );
    if (!ctx.hasUI) await ctx.waitForIdle();
  };

  pi.events.on(GOAL_REQUEST_CHANNEL, () => publish());

  pi.on("session_start", (_event, ctx) => {
    lastCtx = ctx;
    sessionId = ctx.sessionManager.getSessionId();
    let stored: Goal | null = null;
    try {
      stored = sessionId ? readGoal(sessionId) : null;
    } catch (error) {
      ctx.ui.notify(
        `The goal for this session could not be read: ${errorMessage(error)}`,
        "warning",
      );
    }
    goal = stored ? recoverClock(stored) : null;
    if (goal?.status === "active") {
      goal = transition(goal, "paused", "The session was reopened.");
      ctx.ui.notify("Goal paused when the session reopened. Use /goal resume to continue.", "info");
    }
    if (goal) {
      try {
        writeGoal(goal);
      } catch (error) {
        ctx.ui.notify(`The goal could not be saved: ${errorMessage(error)}`, "warning");
      }
    }
    resetContinuations();
    syncHeartbeat();
    publish();
  });

  pi.on("session_shutdown", () => {
    stopHeartbeat();
    stopStatusClock();
    if (goal?.status === "active") {
      try {
        writeGoal(stopClock(goal));
      } catch {}
    }
    pi.events.emit(GOAL_CHANNEL, null);
  });

  pi.on("before_agent_start", (event, ctx) => {
    lastCtx = ctx;
    if (event.messageType === "user") resetContinuations();
    const sections = event.systemPromptOptions.sections;
    if (goal?.status === "active") sections[SECTION] = promptSection(goal);
    else delete sections[SECTION];
  });

  pi.on("tool_execution_end", (event) => {
    if (event.toolName !== "goal" && !event.isError) productiveToolCalls += 1;
  });

  const pauseActive = (reason: string, notice: string, ctx: ExtensionContext) => {
    if (goal?.status !== "active") return;
    save(transition(goal, "paused", reason));
    ctx.ui.notify(notice, "warning");
  };

  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted)
      pauseActive(
        "Interrupted by the user.",
        "Goal paused because the run was interrupted. Use /goal resume to continue.",
        ctx,
      );
    else
      pauseActive(
        "The agent stopped without continuing.",
        "Goal paused because the agent stopped. Use /goal resume to continue.",
        ctx,
      );
  });

  pi.on("agent_before_settle", (event, ctx) => {
    if (goal?.status !== "active") return;
    const progressed = productiveToolCalls > 0;
    const wasContinuation = continuing;
    productiveToolCalls = 0;
    continuing = false;
    if (event.outcome === "error") {
      pauseActive(
        "The run ended with an error.",
        "Goal paused after an error. Use /goal resume to continue.",
        ctx,
      );
      return;
    }
    if (event.outcome !== "completed") return;
    idleContinuations = wasContinuation && !progressed ? idleContinuations + 1 : 0;
    if (idleContinuations >= MAX_IDLE_CONTINUATIONS) {
      pauseActive(
        `No successful tool calls in ${MAX_IDLE_CONTINUATIONS} automatic continuations.`,
        "Goal paused: the agent stopped making progress. Use /goal resume to continue.",
        ctx,
      );
      return;
    }
    if (autoContinuations >= MAX_AUTO_CONTINUATIONS) {
      pauseActive(
        `Reached ${MAX_AUTO_CONTINUATIONS} automatic continuations without a user message.`,
        `Goal paused after ${MAX_AUTO_CONTINUATIONS} automatic continuations. Use /goal resume to continue.`,
        ctx,
      );
      return;
    }
    autoContinuations += 1;
    continuing = true;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message" as const,
          customType: "rosetta-goal-continue",
          content: [
            "The session goal is still active. Continue working toward it.",
            "If it is met, call the goal tool with action complete. If you are blocked, call it with action pause and say why.",
            `Objective: ${goal.objective}`,
          ].join("\n"),
          display: false,
        },
      ],
      continue: true,
    };
  });

  pi.registerTool({
    name: "goal",
    label: "Goal",
    description:
      "Read or change this session's goal. Use complete when the objective is met and verified, pause when blocked on the user, set to define a goal when asked to choose one.",
    promptSnippet: "goal: read, set, pause, resume, or complete the session goal",
    parameters: goalParameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      lastCtx = ctx;
      const respond = (text: string, isError = false) => ({
        content: [{ type: "text" as const, text }],
        details: {},
        isError,
      });
      try {
        if (params.action === "get") return respond(describe(goal, harnesses));
        if (params.action === "set") {
          const objective = params.objective?.trim();
          if (!objective) return respond("set requires an objective.", true);
          setObjective(objective, ctx.cwd);
          return respond(`Goal set: ${goal?.objective}`);
        }
        const current = requireGoal();
        if (params.action === "pause") save(transition(current, "paused", params.reason));
        else if (params.action === "resume") save(transition(current, "active"));
        else save(transition(current, "complete", params.reason));
        if (params.action === "complete")
          ctx.ui.notify(
            `Goal completed in ${formatElapsed(goal ? elapsedSeconds(goal) : 0)}.`,
            "info",
          );
        if (params.action === "pause")
          ctx.ui.notify(
            `Goal paused${params.reason ? `: ${previewLine(params.reason, 100)}` : "."}`,
            "warning",
          );
        return respond(describe(goal, harnesses));
      } catch (error) {
        return respond(errorMessage(error), true);
      }
    },
  });

  const offerImport = async (offer: ImportOffer, ctx: ExtensionCommandContext) => {
    const confirmed = await ctx.ui.confirm(
      "Continue this goal in Pi?",
      [offer.summary, "", previewLine(offer.goal.objective, 400), "", ...offer.notes].join("\n"),
    );
    if (!confirmed) return ctx.ui.notify("Import cancelled.", "info");
    offer.recheck?.();
    save(createGoal({ sessionId, cwd: ctx.cwd, ...offer.goal }));
    resetContinuations();
    ctx.ui.notify(offer.done, "info");
  };

  const importGoal = async (ctx: ExtensionCommandContext) => {
    const { candidates, failures } = await findGoalCandidates(harnesses, ctx.cwd);
    if (failures.length)
      ctx.ui.notify(`Some goal sources could not be read. ${failures.join("; ")}`, "warning");
    if (candidates.length === 0) {
      const names = harnesses.map((harness) => harness.label).join(", ");
      ctx.ui.notify(
        names
          ? `No ${names} goal was found for this repository.`
          : "No harness goal importers are available.",
        "warning",
      );
      return;
    }
    let chosen = candidates[0];
    if (!chosen) return;
    if (candidates.length > 1) {
      const labels = candidates.map(
        (candidate, index) => `${index + 1}. ${candidateLine(candidate, harnesses)}`,
      );
      const picked = await ctx.ui.select("Which goal should Pi continue?", labels);
      if (!picked) return ctx.ui.notify("Import cancelled.", "info");
      chosen = candidates[labels.indexOf(picked)] ?? chosen;
    }
    const from =
      harnesses.find((harness) => harness.id === chosen.harness)?.label ?? chosen.harness;
    const warnings: string[] = [];
    if (chosen.status === "active")
      warnings.push(
        `It is still active in ${from}. Pause it there first so two agents do not work on it at once.`,
      );
    if (chosen.status === "unknown")
      warnings.push(
        `${from} reports the status "${chosen.providerStatus}", which Pi has no match for; it is imported paused.`,
      );
    if (chosen.heuristic)
      warnings.push(`The objective was inferred from files ${from} does not define as goal state.`);
    if (chosen.timeIsEstimate) warnings.push("The elapsed time is estimated from file timestamps.");
    await offerImport(
      {
        summary: candidateLine(chosen, harnesses),
        notes: warnings,
        goal: {
          objective: chosen.objective,
          status: importedStatus(chosen),
          usedSeconds: chosen.usedSeconds,
          source: {
            provider: chosen.harness,
            threadId: chosen.threadId,
            goalId: chosen.goalId,
            transcriptPath: chosen.transcriptPath,
          },
        },
        done: `Imported the ${from} goal into this session.`,
      },
      ctx,
    );
  };

  const importPiGoal = async (sourceSessionId: string, ctx: ExtensionCommandContext) => {
    const load = () => {
      if (sourceSessionId === sessionId)
        throw new Error("That is this session's id; import a goal from another Pi session.");
      if (goal)
        throw new Error(
          "This session already has a goal, and an import would replace it. Start a new session with /new and import there.",
        );
      return readPiGoal(sourceSessionId, ctx.cwd);
    };
    const source = load();
    const time = formatElapsed(source.usedSeconds);
    const left = `The goal stays paused in session ${sourceSessionId}. Do not also resume it there, or two sessions would work on it and both would count its time.`;
    await offerImport(
      {
        summary: `Pi session ${sourceSessionId}  paused  ${time}`,
        notes: [left, "Its conversation is not copied into this session."],
        goal: {
          objective: source.objective,
          status: "paused",
          usedSeconds: source.usedSeconds,
          source: { provider: "pi", threadId: sourceSessionId, goalId: source.id },
        },
        done: `Imported the goal from Pi session ${sourceSessionId}, paused at ${time}. ${left} Use /goal resume to continue it here.`,
        recheck: () => {
          const current = load();
          if (current.id !== source.id || current.updatedAt !== source.updatedAt)
            throw new Error(
              `The goal in Pi session ${sourceSessionId} changed while the import waited for confirmation. Run /goal import ${sourceSessionId} again.`,
            );
        },
      },
      ctx,
    );
  };

  const handleCommand = async (args: string, ctx: ExtensionCommandContext) => {
    lastCtx = ctx;
    const { name, rest } = commandParts(args);
    if (!name || name === "status") {
      ctx.ui.notify(describe(goal, harnesses), "info");
      return;
    }
    if (name === "set") {
      const objective = unwrapQuotes(rest);
      if (!objective) {
        ctx.ui.notify("Asked the model to set the goal.", "info");
        await startWork(
          "Choose the single goal this session should pursue until it is met, based on the conversation so far. Call the goal tool with action set and that objective, then start working on it.",
          ctx,
        );
        return;
      }
      setObjective(objective, ctx.cwd);
      resetContinuations();
      ctx.ui.notify("Goal set. Timer started.", "info");
      await startWork(`Goal set: ${goal?.objective}\nStart working on it.`, ctx);
      return;
    }
    if (name === "pause") {
      save(transition(requireGoal(), "paused", rest || "Paused by the user."));
      ctx.ui.notify("Goal paused.", "info");
      return;
    }
    if (name === "resume") {
      save(transition(requireGoal(), "active"));
      resetContinuations();
      ctx.ui.notify("Goal resumed.", "info");
      await startWork(`Goal resumed: ${goal?.objective}\nContinue working on it.`, ctx);
      return;
    }
    if (name === "cancel") {
      save(transition(requireGoal(), "cancelled", rest || "Cancelled by the user."));
      ctx.ui.notify("Goal cancelled.", "info");
      return;
    }
    if (name === "import") {
      if (rest) await importPiGoal(rest, ctx);
      else await importGoal(ctx);
      return;
    }
    throw new Error(
      "Usage: /goal [set [objective] | pause | resume | cancel | import [session id]]",
    );
  };

  pi.registerCommand("goal", {
    description: "Show, set, pause, resume, cancel, or import this session's goal",
    getArgumentCompletions: (prefix: string) => {
      const items = COMPLETIONS.filter((item) => item.startsWith(prefix)).map((value) => ({
        value,
        label: value,
      }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      try {
        await handleCommand(args, ctx);
      } catch (error) {
        try {
          ctx.ui.notify(errorMessage(error), "error");
        } catch {
          console.error(`rosetta: ${errorMessage(error)}`);
        }
      }
    },
  });
}
