import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerParityCommands } from "./commands.js";
import { registerGoals } from "./goals/index.js";
import { registerHooks } from "./hooks/index.js";
import { registerSources } from "./sources.js";

export default function rosetta(pi: ExtensionAPI): void {
  registerParityCommands(pi);
  registerSources(pi);
  registerHooks(pi);
  registerGoals(pi);
}
