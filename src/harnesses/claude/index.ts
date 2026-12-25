import type { Harness } from "../types.js";
import { claudeGoals } from "./goals.js";
import { claudeHooks } from "./hooks.js";
import { claudeRules } from "./memory.js";
import { claudeRulesOnAccess } from "./nested.js";
import { target } from "./profile.js";
import { claudeCommands, claudeMcp, claudeSkills } from "./resources.js";
import { claudeHome } from "./settings.js";

export const claude: Harness & { target: typeof target } = {
  id: "claude",
  label: "Claude Code",
  target,
  home: claudeHome,
  rules: claudeRules,
  rulesOnAccess: claudeRulesOnAccess,
  skills: claudeSkills,
  commands: claudeCommands,
  mcp: claudeMcp,
  hooks: claudeHooks,
  goals: claudeGoals,
};
