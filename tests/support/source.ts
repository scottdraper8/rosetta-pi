import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const sourceRoot = (): string => process.env.ROSETTA_SOURCE_ROOT ?? join(repoRoot, "src");

let registered = false;

/**
 * Imports a module under `src/` (or under ROSETTA_SOURCE_ROOT, which the sensitivity runner points
 * at a mutated copy). Rosetta's sources use `.js` specifiers for `.ts` files, which Pi's loader
 * resolves and plain Node does not, so relative `.js` imports fall back to the `.ts` file.
 */
export async function importSource<T>(path: string): Promise<T> {
  if (!registered) {
    registered = true;
    registerHooks({
      resolve(specifier, context, next) {
        if (
          context.parentURL?.startsWith("file:") &&
          (specifier.startsWith("./") || specifier.startsWith("../")) &&
          specifier.endsWith(".js")
        ) {
          const url = new URL(specifier, context.parentURL);
          if (!existsSync(url)) {
            const ts = new URL(`${url.href.slice(0, -3)}.ts`);
            if (existsSync(ts)) return next(ts.href, context);
          }
        }
        return next(specifier, context);
      },
    });
  }
  return (await import(pathToFileURL(join(sourceRoot(), path)).href)) as T;
}
