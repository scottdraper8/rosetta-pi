import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type SettingItem,
  SettingsList,
  type TUI,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { HarnessId } from "./harnesses/types.js";
import {
  type ImportItem,
  type ImportKind,
  readSelection,
  saveBundled,
  saveItem,
} from "./imports.js";
import { displayPath, previewLine } from "./shared.js";

export const BUNDLED_ROW = "@bundled";
const RESERVED_ROWS = 10;
const KIND_ORDER: readonly ImportKind[] = ["skill", "command", "rule", "hook", "agent"];
const ON = "on";
const OFF = "off";

const LABEL_WIDTH = 36;

function label(item: ImportItem): string {
  return previewLine(`${item.kind} ${item.kind === "command" ? "/" : ""}${item.name}`, LABEL_WIDTH);
}

function describe(item: ImportItem, harnessLabel: (id: HarnessId) => string): string {
  const parts = [harnessLabel(item.harness), item.scope];
  if (item.bundled) parts.push(`bundled with ${harnessLabel(item.harness)}`);
  if (item.held) parts.push(item.held);
  parts.push(displayPath(item.path));
  if (item.detail) parts.push(item.detail);
  return parts.join(" · ");
}

function sorted(items: readonly ImportItem[]): ImportItem[] {
  return [...items].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.harness.localeCompare(b.harness) ||
      a.name.localeCompare(b.name) ||
      a.path.localeCompare(b.path),
  );
}

class ImportsView implements Component {
  readonly capturesViewportInput = true;
  private readonly list: SettingsList;
  private readonly theme: Theme;
  private readonly items: Map<string, ImportItem>;
  private readonly notes: readonly string[];
  readonly changed = new Set<ImportKind>();

  constructor(
    items: readonly ImportItem[],
    harnessLabel: (id: HarnessId) => string,
    tui: TUI,
    theme: Theme,
    done: () => void,
    notes: readonly string[] = [],
  ) {
    this.theme = theme;
    this.notes = notes;
    const unique = new Map<string, ImportItem>();
    for (const item of sorted(items)) if (!unique.has(item.key)) unique.set(item.key, item);
    this.items = unique;
    const selection = readSelection();
    const rows: SettingItem[] = [
      {
        id: BUNDLED_ROW,
        label: "provider-bundled skills",
        description:
          "Skills a harness ships with itself, such as Codex's .system skills and Grok's bundled skills. A row below you set yourself keeps its own setting.",
        currentValue: selection.bundled ? ON : OFF,
        values: [OFF, ON],
      },
      ...[...unique.values()].map((item) => ({
        id: item.key,
        label: label(item),
        description: describe(item, harnessLabel),
        currentValue: selection.on(item.key, item.bundled) ? ON : OFF,
        values: [ON, OFF],
      })),
    ];
    this.list = new SettingsList(
      rows,
      Math.max(3, tui.terminal.rows - RESERVED_ROWS),
      {
        label: (text, selected) => (selected ? theme.fg("accent", text) : text),
        value: (text, selected) => (selected ? theme.fg("accent", text) : theme.fg("muted", text)),
        description: (text) => theme.fg("dim", text),
        cursor: theme.fg("accent", "→ "),
        hint: (text) => theme.fg("dim", text),
      },
      (id, value) => this.change(id, value === ON),
      done,
      { enableSearch: true },
    );
  }

  private change(id: string, on: boolean): void {
    if (id === BUNDLED_ROW) {
      saveBundled(on);
      const selection = readSelection();
      for (const item of this.items.values())
        if (item.bundled) {
          this.list.updateValue(item.key, selection.on(item.key, true) ? ON : OFF);
          this.changed.add(item.kind);
        }
      return;
    }
    const item = this.items.get(id);
    if (!item) return;
    saveItem(item.key, on, item.bundled);
    this.changed.add(item.kind);
  }

  render(width: number): string[] {
    return [
      this.theme.fg("border", "─".repeat(width)),
      truncateToWidth(` ${this.theme.bold(this.theme.fg("accent", "Rosetta"))}`, width),
      truncateToWidth(
        this.theme.fg(
          "dim",
          " What rosetta loads from other harnesses. Space toggles, type to search, Esc closes.",
        ),
        width,
      ),
      ...this.notes.map((note) => truncateToWidth(this.theme.fg("warning", ` ${note}`), width)),
      "",
      ...this.list.render(width),
      this.theme.fg("border", "─".repeat(width)),
    ];
  }

  handleInput(data: string): void {
    this.list.handleInput(data);
  }

  invalidate(): void {
    this.list.invalidate();
  }
}

/** Opens the toggle list and resolves, once it closes, to the kinds of item whose setting changed. */
export async function showImports(
  ctx: ExtensionContext,
  items: readonly ImportItem[],
  harnessLabel: (id: HarnessId) => string,
  notes: readonly string[] = [],
): Promise<Set<ImportKind>> {
  let view: ImportsView | undefined;
  await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
    view = new ImportsView(items, harnessLabel, tui, theme, () => done(), notes);
    return view;
  });
  return view?.changed ?? new Set();
}

/** The list as text, for modes without Pi's terminal UI. */
export function importLines(
  items: readonly ImportItem[],
  harnessLabel: (id: HarnessId) => string,
  notes: readonly string[] = [],
): string[] {
  const selection = readSelection();
  const lines = [
    "**Rosetta**",
    "",
    `Provider-bundled skills: ${selection.bundled ? ON : OFF}`,
    "Change these in Pi's terminal UI with /rosetta; /rosetta status shows what loaded and why.",
    ...notes,
    "",
  ];
  if (items.length === 0) lines.push("- none");
  for (const item of sorted(items))
    lines.push(
      `- ${selection.on(item.key, item.bundled) ? ON : OFF}: ${label(item)} (${describe(item, harnessLabel)})`,
    );
  return lines;
}
