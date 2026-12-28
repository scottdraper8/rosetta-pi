import type { AgentModel } from "./harnesses/types.js";

export const MODEL_IDS = {
  claims: ["PI-48"],
  vendorPrefix: /^(?:[a-z]+\.)+(?=[a-z])/,
  suffixes: [/:batch$/, /-batch$/, /-v\d+(?::\d+)?$/, /-\d{8}$/],
  versionDot: /(\d)\.(?=\d)/g,
} as const;

export interface KnownModel {
  provider: string;
  id: string;
  /** Whether Pi has credentials for the model's provider. */
  available: boolean;
}

export interface ParentModel {
  provider: string;
  id: string;
}

export type ModelChoice = { value: string } | { problem: string };

/**
 * The id a model has whichever provider serves it: no router or vendor prefix, no batch, revision
 * or date suffix, and version parts joined by hyphens.
 */
export function canonicalModelId(id: string): string {
  let text = id.toLowerCase();
  text = text.slice(text.lastIndexOf("/") + 1).replace(MODEL_IDS.vendorPrefix, "");
  for (const suffix of MODEL_IDS.suffixes) text = text.replace(suffix, "");
  return text.replace(MODEL_IDS.versionDot, "$1-");
}

function familyVersion(pattern: RegExp, id: string): number[] | undefined {
  const match = pattern.exec(canonicalModelId(id));
  const version = match?.[1];
  if (version === undefined) return undefined;
  const parts = version.split("-").map(Number);
  return parts.every(Number.isFinite) ? parts : undefined;
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? -1) - (b[index] ?? -1);
    if (difference) return difference;
  }
  return 0;
}

export function resolveModel(
  model: AgentModel,
  known: readonly KnownModel[],
  options: { parent?: ParentModel; accept(value: string): boolean },
): ModelChoice {
  const value = (item: { provider: string; id: string }) => `${item.provider}/${item.id}`;
  const { parent, accept } = options;
  if (
    model.followParent &&
    model.family &&
    parent &&
    familyVersion(model.family.pattern, parent.id) &&
    accept(value(parent))
  )
    return { value: value(parent) };
  const preferred = [...(parent ? [parent.provider] : []), ...model.providers];
  const rank = (provider: string) => {
    const index = preferred.indexOf(provider);
    return index === -1 ? preferred.length : index;
  };
  const byProvider = (a: KnownModel, b: KnownModel) => rank(a.provider) - rank(b.provider);
  const usable = (pool: readonly KnownModel[]) => pool.filter((item) => accept(value(item)));
  const pick = (pool: readonly KnownModel[]): KnownModel | undefined => {
    for (const id of model.ids) {
      const wanted = canonicalModelId(id);
      const exact = pool.filter((item) => item.id === id).sort(byProvider);
      const same = pool.filter((item) => canonicalModelId(item.id) === wanted).sort(byProvider);
      const found = exact[0] ?? same[0];
      if (found) return found;
    }
    const family = model.family;
    if (!family) return undefined;
    const members = pool.flatMap((item) => {
      const version = familyVersion(family.pattern, item.id);
      return version ? [{ item, version }] : [];
    });
    members.sort((a, b) => compareVersions(b.version, a.version) || byProvider(a.item, b.item));
    return members[0]?.item;
  };
  const all = usable(known);
  const found =
    pick(all.filter((item) => item.available)) ??
    pick(all.filter((item) => model.providers.includes(item.provider)));
  if (found) return { value: value(found) };
  const wanted = [...model.ids, ...(model.family ? [`the newest ${model.family.name}`] : [])];
  return {
    problem: `no provider with credentials, and none of ${model.providers.join(", ")}, serves ${wanted.join(" or ") || "it"}`,
  };
}
