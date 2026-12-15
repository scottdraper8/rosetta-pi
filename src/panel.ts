import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Keybinding,
  type KeybindingsManager,
  type TUI,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const WIDGET = "rosetta";
const RESERVED_ROWS = 8;

function heading(line: string): string | undefined {
  return /^\*\*(.+)\*\*$/.exec(line)?.[1];
}

class Panel implements Component {
  private readonly lines: string[];
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private readonly close: () => void;
  private top = 0;
  private wrappedCount = 0;

  constructor(
    lines: string[],
    tui: TUI,
    theme: Theme,
    keybindings: KeybindingsManager,
    close: () => void,
  ) {
    this.lines = lines;
    this.tui = tui;
    this.theme = theme;
    this.keybindings = keybindings;
    this.close = close;
  }

  private viewport(): number {
    return Math.max(3, this.tui.terminal.rows - RESERVED_ROWS);
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - 2);
    const wrapped = this.lines.flatMap((line) => {
      const title = heading(line);
      const text = title ? this.theme.bold(this.theme.fg("accent", title)) : line;
      return text ? wrapTextWithAnsi(text, inner).map((part) => ` ${part}`) : [""];
    });
    this.wrappedCount = wrapped.length;
    const height = Math.min(wrapped.length, this.viewport());
    this.top = Math.max(0, Math.min(this.top, wrapped.length - height));
    const end = this.top + height;
    const position =
      wrapped.length > height
        ? `${this.top + 1}-${end} of ${wrapped.length} · ↑↓ to scroll · `
        : "";
    return [
      this.theme.fg("border", "─".repeat(width)),
      ...wrapped.slice(this.top, end),
      truncateToWidth(this.theme.fg("dim", ` ${position}Esc to close`), width),
      this.theme.fg("border", "─".repeat(width)),
    ];
  }

  handleInput(data: string): void {
    const page = this.viewport();
    const matches = (id: Keybinding) => this.keybindings.matches(data, id);
    if (matches("tui.select.cancel") || matches("tui.select.confirm")) {
      this.close();
      return;
    }
    const before = this.top;
    if (matches("tui.select.up")) this.top -= 1;
    else if (matches("tui.select.down")) this.top += 1;
    else if (matches("tui.select.pageUp")) this.top -= page;
    else if (matches("tui.select.pageDown")) this.top += page;
    this.top = Math.max(0, Math.min(this.top, this.wrappedCount - 1));
    if (this.top !== before) this.tui.requestRender();
  }

  invalidate(): void {}
}

export async function showPanel(ctx: ExtensionContext, lines: string[]): Promise<void> {
  if (!ctx.hasUI) return;
  if (ctx.mode !== "tui") {
    ctx.ui.setWidget(WIDGET, lines);
    return;
  }
  await ctx.ui.custom<void>(
    (tui, theme, keybindings, done) => new Panel(lines, tui, theme, keybindings, () => done()),
  );
}
