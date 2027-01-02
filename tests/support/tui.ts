import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export const KEY = {
  enter: "\r",
  escape: "\x1b",
  down: "\x1b[B",
  backspace: "\x7f",
} as const;

/** Keys that type a search query, confirm the row it selects, and clear the query again. */
export const toggleFirstMatch = (query: string): string[] => [
  ...query,
  KEY.enter,
  ...Array.from(query, () => KEY.backspace),
];

const WIDTH = 160;

/**
 * Runs a ctx.ui.custom component as Pi's terminal UI would, with a plain theme: renders it, feeds it
 * the keys, and records every render. The component must close itself by the last key.
 */
export function scriptedCustom(
  keys: readonly string[],
  renders: string[][] = [],
): ExtensionUIContext["custom"] {
  return (async (factory: Parameters<ExtensionUIContext["custom"]>[0]) => {
    let closed = false;
    let result: unknown;
    const tui = { terminal: { rows: 60, columns: WIDTH }, requestRender() {} };
    const theme = new Proxy(
      {},
      {
        get:
          () =>
          (...args: unknown[]) =>
            String(args.at(-1) ?? ""),
      },
    );
    const component = await factory(tui as never, theme as never, {} as never, (value: unknown) => {
      closed = true;
      result = value;
    });
    renders.push([...component.render(WIDTH)]);
    for (const key of keys) {
      if (closed) throw new Error("the component closed before every key was sent");
      component.handleInput?.(key);
      if (!closed) renders.push([...component.render(WIDTH)]);
    }
    if (!closed) throw new Error("the component did not close");
    return result;
  }) as ExtensionUIContext["custom"];
}
