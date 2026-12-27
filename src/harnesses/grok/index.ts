import type { Harness } from "../types.js";
import { grokAgents } from "./agents.js";
import { grokGoals } from "./goals.js";
import { grokHooks } from "./hooks.js";
import { grokHome } from "./paths.js";
import { target } from "./profile.js";
import { grokCommands, grokRules, grokSkills } from "./resources.js";

export const grok: Harness & { target: typeof target } = {
  id: "grok",
  label: "Grok Build",
  target,
  home: grokHome,
  rules: grokRules,
  rulesOnAccess: () => ({ items: [], diagnostics: [] }),
  skills: grokSkills,
  commands: grokCommands,
  agents: grokAgents,
  hooks: grokHooks,
  goals: grokGoals,
};
