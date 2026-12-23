import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ExtensionFactory,
  type ExtensionUIContext,
  hasTrustRequiringProjectResources,
  ModelRuntime,
  ProjectTrustStore,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { TestEnv } from "./env.ts";
import { importSource } from "./source.ts";

export { fauxAssistantMessage, fauxToolCall };

/** One assistant message that calls a tool. */
export const toolTurn = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

/** One assistant message with text and no tool call. */
export const reply = (text: string) => fauxAssistantMessage(text);

export interface PiObservation {
  /** `ctx.isProjectTrusted()` at session_start, as Pi reports it to extensions. */
  projectTrusted: boolean | undefined;
  /** Every tool_result Pi emitted, in order. */
  toolResults: { toolName: string; isError: boolean; text: string }[];
  /** The system prompt of each model request. */
  systemPrompts: string[];
  /** Messages sent to the model, per request, flattened to role and text. */
  requests: { role: string; text: string }[][];
}

export interface StartOptions {
  env: TestEnv;
  /** Session working directory; defaults to the repository root. */
  cwd?: string;
  responses?: FauxResponseStep[];
  /** Replaces rosetta's default export, as the sensitivity runner does for interface-level mutants. */
  extension?: ExtensionFactory;
  /** Other installed extensions, loaded before rosetta. */
  extensions?: ExtensionFactory[];
  /** Answer to every `ctx.ui.confirm`; absent means the session has no UI. */
  confirm?: boolean;
  tools?: string[];
  /**
   * `print` binds extensions the way Pi's print mode does (mode `print`, a real `waitForIdle` for
   * commands) and makes `prompt` return when `session.prompt` does, without waiting for idle.
   */
  mode?: "print";
}

export interface TestSession {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  observed: PiObservation;
  confirms: { title: string; message: string }[];
  prompt(text: string): Promise<void>;
  /** Emits session_shutdown (reason quit) and disposes the session. */
  end(): Promise<void>;
}

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: { type?: string; text?: string; name?: string; arguments?: unknown }) => {
      if (part.type === "text") return part.text ?? "";
      if (part.type === "toolCall")
        return `[toolCall ${part.name} ${JSON.stringify(part.arguments)}]`;
      return "";
    })
    .join("\n");
};

export async function loadRosetta(): Promise<ExtensionFactory> {
  const module = await importSource<{ default: ExtensionFactory }>("index.ts");
  return module.default;
}

/**
 * A real Pi session: `createAgentSession` with an in-memory session manager, a
 * `DefaultResourceLoader` that loads rosetta through `extensionFactories`, and the pi-ai faux
 * provider. Project trust is resolved the way Pi's CLI resolves it without a CLI override (saved
 * decision, else trusted unless Pi's own trust-requiring resources exist; evidence X-11@pi).
 */
export async function startSession(options: StartOptions): Promise<TestSession> {
  const { env } = options;
  const cwd = options.cwd ?? env.repo;
  const faux = fauxProvider();
  const modelRuntime = await ModelRuntime.create({
    authPath: `${env.agentDir}/auth.json`,
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const model = faux.getModel();

  const projectTrusted =
    new ProjectTrustStore(env.agentDir).get(cwd) ?? !hasTrustRequiringProjectResources(cwd);
  const settingsManager = SettingsManager.create(cwd, env.agentDir, { projectTrusted });

  const observed: PiObservation = {
    projectTrusted: undefined,
    toolResults: [],
    systemPrompts: [],
    requests: [],
  };
  const observer: ExtensionFactory = (pi: ExtensionAPI) => {
    pi.on("session_start", (_event, ctx) => {
      observed.projectTrusted = ctx.isProjectTrusted();
    });
    pi.on("tool_result", (event) => {
      observed.toolResults.push({
        toolName: event.toolName,
        isError: event.isError,
        text: textOf(event.content),
      });
    });
  };

  const rosetta = options.extension ?? (await loadRosetta());
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: env.agentDir,
    settingsManager,
    extensionFactories: [observer, ...(options.extensions ?? []), rosetta],
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir: env.agentDir,
    model,
    thinkingLevel: "off",
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
    tools: options.tools ?? ["read", "bash", "edit", "write"],
  });

  const recordRequest: FauxResponseStep = (context) => {
    const messages = context.messages.map((message) => {
      const sections = (message as { sections?: Record<string, string | null> }).sections ?? {};
      const extra = Object.values(sections).filter((value) => typeof value === "string");
      return {
        role: message.role,
        text: [textOf((message as { content?: unknown }).content), ...extra].join("\n"),
      };
    });
    observed.systemPrompts.push(
      messages
        .filter((message) => message.role === "system")
        .map((message) => message.text)
        .join("\n"),
    );
    observed.requests.push(messages);
    return fauxAssistantMessage("");
  };
  const wrap = (step: FauxResponseStep): FauxResponseStep => {
    return async (context, streamOptions, state, requestModel) => {
      recordRequest(context, streamOptions, state, requestModel);
      return typeof step === "function" ? step(context, streamOptions, state, requestModel) : step;
    };
  };
  faux.setResponses((options.responses ?? []).map(wrap));

  const confirms: { title: string; message: string }[] = [];
  const bindings: Parameters<AgentSession["bindExtensions"]>[0] = {};
  if (options.confirm !== undefined) {
    const answer = options.confirm;
    bindings.uiContext = uiContext(async (title, message) => {
      confirms.push({ title, message });
      return answer;
    });
  }
  if (options.mode === "print") {
    const refuse = async () => {
      throw new Error("not available in the test print mode");
    };
    bindings.mode = "print";
    bindings.commandContextActions = {
      waitForIdle: () => session.waitForIdle(),
      newSession: refuse,
      fork: refuse,
      navigateTree: refuse,
      switchSession: refuse,
      reload: refuse,
    };
  }
  await session.bindExtensions(bindings);

  return {
    session,
    faux,
    observed,
    confirms,
    async prompt(text) {
      await session.prompt(text);
      if (options.mode !== "print") await session.waitForIdle();
    },
    async end() {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
    },
  };
}

function uiContext(
  confirm: (title: string, message: string) => Promise<boolean>,
): ExtensionUIContext {
  const noop = () => {};
  const base = {
    select: async () => undefined,
    confirm,
    input: async () => undefined,
    notify: noop,
    onTerminalInput: () => noop,
    setStatus: noop,
    setWorkingMessage: noop,
    setWorkingVisible: noop,
    setWorkingIndicator: noop,
    setHiddenThinkingLabel: noop,
    setWidget: noop,
    setFooter: noop,
    setHeader: noop,
    setTitle: noop,
    custom: async () => undefined,
    pasteToEditor: noop,
    setEditorText: noop,
    getEditorText: () => "",
    editor: async () => undefined,
    setEditorComponent: noop,
  };
  return new Proxy(base, {
    get(target, key) {
      return key in target ? target[key as keyof typeof target] : noop;
    },
  }) as unknown as ExtensionUIContext;
}

/** Tool text the model received for each tool result, in order. */
export function toolResultTexts(observed: PiObservation): string[] {
  return (
    observed.requests
      .at(-1)
      ?.filter((m) => m.role === "toolResult")
      .map((m) => m.text) ?? []
  );
}
