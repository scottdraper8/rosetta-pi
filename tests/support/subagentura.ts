import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

export const REGISTER_EVENT = "pi-subagentura:runtime-agent-register:v1";

export interface RuntimeDefinition {
  description: string;
  systemPrompt: string;
  tools?: string[];
  model?: string;
  thinkingLevel?: string;
}

export interface SubagenturaStore {
  agents: Map<string, RuntimeDefinition>;
  log: string[];
  requests: Array<{ name: unknown; definition: unknown; version: unknown }>;
}

export function subagenturaStore(): SubagenturaStore {
  return { agents: new Map(), log: [], requests: [] };
}

const DEFINITION_FIELDS = new Set([
  "description",
  "systemPrompt",
  "tools",
  "model",
  "thinkingLevel",
]);

/**
 * A stand-in for pi-subagentura 4.8.0's runtime agent registry, built from its README (Named agents,
 * lines 708-717):
 *
 * > pi.events.emit("pi-subagentura:runtime-agent-register:v1", request);
 * > if (!request.result) throw new Error("pi-subagentura is not loaded");
 * > if (!request.result.ok) throw request.result.error;
 * > const { registration } = request.result;
 * >
 * > Call `registration.dispose()` to remove the profile. Runtime definitions take
 * > an optional tool array, `model` and `thinkingLevel`. A second registration with
 * > the same name fails.
 *
 * The store outlives a reload, so a registration that was never disposed still holds its name.
 */
export function subagenturaDouble(store: SubagenturaStore): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.events.on(REGISTER_EVENT, (data) => {
      const request = data as {
        version?: unknown;
        name?: unknown;
        definition?: unknown;
        result?: unknown;
      };
      if (typeof request !== "object" || request === null || request.result !== undefined) return;
      store.requests.push({
        version: request.version,
        name: request.name,
        definition: structuredClone(request.definition),
      });
      const name = request.name;
      const definition = request.definition as RuntimeDefinition | undefined;
      if (
        request.version !== 1 ||
        typeof name !== "string" ||
        typeof definition !== "object" ||
        definition === null ||
        Object.keys(definition).some((key) => !DEFINITION_FIELDS.has(key))
      ) {
        store.log.push(`refuse ${String(name)}`);
        request.result = { ok: false, error: new Error("Invalid named agent definition") };
        return;
      }
      if (store.agents.has(name)) {
        store.log.push(`refuse ${name}`);
        request.result = { ok: false, error: new Error(`Ambiguous named agent: ${name}`) };
        return;
      }
      const stored = structuredClone(definition);
      store.agents.set(name, stored);
      store.log.push(`register ${name}`);
      request.result = {
        ok: true,
        registration: {
          dispose() {
            store.log.push(`dispose ${name}`);
            if (store.agents.get(name) === stored) store.agents.delete(name);
          },
        },
      };
    });
  };
}

/** Records every registration request and answers none, as Pi's event bus does without pi-subagentura. */
export function registrationObserver(store: SubagenturaStore): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.events.on(REGISTER_EVENT, (data) => {
      const request = data as { version?: unknown; name?: unknown; definition?: unknown };
      store.requests.push({
        version: request.version,
        name: request.name,
        definition: structuredClone(request.definition),
      });
    });
  };
}

/** pi-subagentura 4.8.0 `resolveNamedModel` as its README states it (lines 665-667). */
export function launchModel(
  known: ReadonlyArray<{ provider: string; id: string }>,
  requested: string,
): string | Error {
  const qualified = requested.includes("/");
  const matches = known.filter(
    ({ provider, id }) => (qualified ? `${provider}/${id}` : id) === requested,
  );
  const [only] = matches;
  if (matches.length === 1 && only) return `${only.provider}/${only.id}`;
  return new Error(matches.length ? `Ambiguous model ${requested}` : `Unknown model ${requested}`);
}
