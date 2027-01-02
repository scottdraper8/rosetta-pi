import {
  type FauxModelDefinition,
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

export const toolTurn = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

export const reply = (text: string) => fauxAssistantMessage(text);

export interface PiObservation {
  projectTrusted: boolean | undefined;
  toolResults: { toolName: string; isError: boolean; text: string; details: unknown }[];
  systemPrompts: string[];
  requests: { role: string; text: string }[][];
  /** The tools offered with each model request, by name and description. */
  requestTools: { name: string; description: string }[][];
  /** The reasoning level each model request asked for. */
  requestReasoning: (string | undefined)[];
}

export interface StartOptions {
  env: TestEnv;
  cwd?: string;
  responses?: FauxResponseStep[];
  /** The scripted models to register; the first is the session's model. */
  fauxModels?: FauxModelDefinition[];
  extension?: ExtensionFactory;
  extensions?: ExtensionFactory[];
  /** Extension entry files Pi loads itself, as it loads installed packages. */
  extensionPaths?: string[];
  confirm?: boolean;
  /** A file-backed session to run instead of an in-memory one. */
  sessionManager?: SessionManager;
  tools?: string[];
  mode?: "print" | "tui";
  /** Answers ctx.ui.custom, as Pi's terminal UI would run the component; binds the UI as confirm does. */
  custom?: ExtensionUIContext["custom"];
  /** Keeps the session in a file, as Pi does outside tests, so a transcript exists once a reply is saved. */
  persist?: boolean;
}

export interface TestSession {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  observed: PiObservation;
  confirms: { title: string; message: string }[];
  workingMessages: (string | undefined)[];
  widgets: Map<string, readonly string[]>;
  notifications: string[];
  /** The session changes extension commands asked Pi for: shutdown, new and fork. */
  sessionActions: string[];
  prompt(text: string): Promise<void>;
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

export async function startSession(options: StartOptions): Promise<TestSession> {
  const { env } = options;
  const cwd = options.cwd ?? env.repo;
  const faux = fauxProvider(options.fauxModels ? { models: options.fauxModels } : undefined);
  const modelRuntime = await ModelRuntime.create({
    authPath: `${env.agentDir}/auth.json`,
    modelsPath: null,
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
    requestTools: [],
    requestReasoning: [],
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
        details: event.details,
      });
    });
  };

  const rosetta = options.extension ?? (await loadRosetta());
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: env.agentDir,
    settingsManager,
    extensionFactories: [observer, ...(options.extensions ?? []), rosetta],
    additionalExtensionPaths: options.extensionPaths ?? [],
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir: env.agentDir,
    model,
    thinkingLevel: "off",
    modelRuntime,
    resourceLoader,
    sessionManager:
      options.sessionManager ??
      (options.persist
        ? SessionManager.create(cwd, `${env.agentDir}/sessions`)
        : SessionManager.inMemory(cwd)),
    settingsManager,
    tools: options.tools ?? ["read", "bash", "edit", "write"],
  });

  const recordRequest: FauxResponseStep = (context, streamOptions) => {
    observed.requestReasoning.push(streamOptions?.reasoning);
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
    const tools = new Map<string, string>();
    for (const message of context.messages) {
      if (message.role !== "system") continue;
      const system = message as {
        toolsAdded?: { name: string; description: string }[];
        toolsRemoved?: { name: string }[];
      };
      for (const tool of system.toolsRemoved ?? []) tools.delete(tool.name);
      for (const tool of system.toolsAdded ?? []) tools.set(tool.name, tool.description);
    }
    observed.requestTools.push([...tools].map(([name, description]) => ({ name, description })));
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
  const workingMessages: (string | undefined)[] = [];
  const widgets = new Map<string, readonly string[]>();
  const notifications: string[] = [];
  const bindings: Parameters<AgentSession["bindExtensions"]>[0] = {};
  if (options.confirm !== undefined || options.custom !== undefined) {
    const answer = options.confirm ?? false;
    bindings.uiContext = uiContext(
      async (title, message) => {
        confirms.push({ title, message });
        return answer;
      },
      (message) => workingMessages.push(message),
      (key, lines) => {
        if (Array.isArray(lines)) widgets.set(key, [...lines]);
        else widgets.delete(key);
      },
      (message) => notifications.push(message),
      options.custom,
    );
  }
  const sessionActions: string[] = [];
  const refuse = async () => {
    throw new Error("not available in tests");
  };
  if (options.mode) bindings.mode = options.mode;
  bindings.shutdownHandler = () => {
    sessionActions.push("shutdown");
  };
  bindings.commandContextActions = {
    waitForIdle: () => session.waitForIdle(),
    newSession:
      options.mode === "print"
        ? refuse
        : async () => {
            sessionActions.push("new");
            return { cancelled: false };
          },
    fork:
      options.mode === "print"
        ? refuse
        : async (entryId, forkOptions) => {
            sessionActions.push(`fork ${entryId} ${forkOptions?.position ?? "before"}`);
            return { cancelled: false };
          },
    navigateTree: refuse,
    switchSession: refuse,
    reload: refuse,
  };
  await session.bindExtensions(bindings);

  return {
    session,
    faux,
    observed,
    confirms,
    workingMessages,
    widgets,
    notifications,
    sessionActions,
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
  setWorkingMessage: (message?: string) => void,
  setWidget: (key: string, lines: unknown) => void,
  notify: (message: string) => void,
  custom: ExtensionUIContext["custom"] = async () => undefined as never,
): ExtensionUIContext {
  const noop = () => {};
  const base = {
    select: async () => undefined,
    confirm,
    input: async () => undefined,
    notify,
    onTerminalInput: () => noop,
    setStatus: noop,
    setWorkingMessage,
    setWorkingVisible: noop,
    setWorkingIndicator: noop,
    setHiddenThinkingLabel: noop,
    setWidget,
    setFooter: noop,
    setHeader: noop,
    setTitle: noop,
    custom,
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

export function toolResultTexts(observed: PiObservation): string[] {
  return (
    observed.requests
      .at(-1)
      ?.filter((m) => m.role === "toolResult")
      .map((m) => m.text) ?? []
  );
}
