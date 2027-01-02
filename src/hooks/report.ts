import type { Diagnostic, Harness } from "../harnesses/types.js";
import { displayPath, previewLine } from "../shared.js";
import type { TrustDecision } from "../trust.js";
import { crossHarnessDuplicates, describeHandler, type HookDiscoveryResult } from "./engine.js";

export function trustLines(trust: TrustDecision): string[] {
  const where = displayPath(trust.key);
  if (trust.state === "trusted")
    return [
      `Project trust: trusted (${trust.source === "pi" ? "Pi's saved decision" : "rosetta's saved decision"} for ${where})`,
    ];
  if (trust.state === "untrusted")
    return [
      `Project trust: not trusted (${trust.source === "pi" ? "Pi's saved decision" : "rosetta's saved decision"} for ${where})`,
      trust.source === "pi"
        ? "Pi's saved decision takes precedence; change it in Pi to run project hooks."
        : "Run /rosetta trust to run project hooks and load project skills and commands.",
    ];
  return [
    `Project trust: undecided for ${where}`,
    "Project hooks, skills, and commands stay off until you run /rosetta trust (or /rosetta untrust to stop asking).",
  ];
}

export function diagnosticLine(item: Diagnostic, harnesses: readonly Harness[]): string {
  const label = harnesses.find((harness) => harness.id === item.harness)?.label ?? item.harness;
  const where = item.path ? ` (${displayPath(item.path)})` : "";
  const subject = item.subject ? `${previewLine(item.subject, 60)}: ` : "";
  return `- ${label} ${item.kind}: ${subject}${item.message}${where}`;
}

export function hookReport(
  found: HookDiscoveryResult,
  runtime: readonly Diagnostic[],
  harnesses: readonly Harness[],
): string[] {
  const lines = ["**Hooks**"];
  const duplicates = crossHarnessDuplicates(found.harnesses);
  const dropped = new Map(duplicates.map((pair) => [pair.dropped, pair.kept]));
  let any = false;
  for (const { harness, handlers, withheld, off } of found.harnesses) {
    for (const handler of handlers) {
      any = true;
      const kept = dropped.get(handler);
      const note = kept
        ? ` (runs once, as the ${harnesses.find((item) => item.id === kept.harness)?.label ?? kept.harness} hook)`
        : "";
      lines.push(
        `- ${harness.label} ${describeHandler(handler)} (${displayPath(handler.source)})${note}`,
      );
    }
    for (const handler of withheld) {
      any = true;
      lines.push(
        `- ${harness.label} ${describeHandler(handler)} (${displayPath(handler.source)}) (not run until the project is trusted)`,
      );
    }
    for (const handler of off) {
      any = true;
      lines.push(
        `- ${harness.label} ${describeHandler(handler)} (${displayPath(handler.source)}) (turned off in /rosetta imports)`,
      );
    }
  }
  if (!any) lines.push("- none");
  const problems = [...found.harnesses.flatMap((item) => item.diagnostics), ...runtime];
  if (problems.length)
    lines.push(
      "",
      "Hooks not run or not run as written:",
      ...problems.map((item) => diagnosticLine(item, harnesses)),
    );
  return lines;
}
