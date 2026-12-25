import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { harnesses } from "./harnesses/registry.js";
import { registerRosetta } from "./rosetta.js";

export default function rosetta(pi: ExtensionAPI): void {
  registerRosetta(pi, harnesses);
}
