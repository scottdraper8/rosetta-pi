import type { Harness } from "../types.js";
import { codexAgents } from "./agents.js";
import { codexHome } from "./config.js";
import { codexGoals } from "./goals.js";
import { codexHooks } from "./hooks.js";
import { target } from "./profile.js";
import { codexCommands, codexRules, codexSkills } from "./resources.js";

export const codex: Harness & { target: typeof target } = {
  id: "codex",
  label: "Codex",
  target,
  home: codexHome,
  rules: codexRules,
  rulesOnAccess: () => ({ items: [], diagnostics: [] }),
  skills: codexSkills,
  commands: codexCommands,
  agents: codexAgents,
  hooks: codexHooks,
  goals: codexGoals,
};
