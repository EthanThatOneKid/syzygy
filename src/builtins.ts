/**
 * Node built-ins, fetched when a function needs them instead of imported at
 * the top of a module. A top-level `import "node:fs"` stops the whole library
 * from loading in a browser or a Cloudflare Worker; fetching it on first use
 * means only the file and process features fail there, with a clear error.
 *
 * `process.getBuiltinModule` is synchronous, so sync APIs keep their
 * signatures, and it is not an import, so bundlers have nothing to resolve.
 * Node 22.3+ (and 20.16+), Bun and Deno provide it.
 */

type Fs = typeof import("node:fs");
type FsPromises = typeof import("node:fs/promises");
type Os = typeof import("node:os");
type Path = typeof import("node:path");

function builtin<T>(id: string, feature: string): T {
  const host = globalThis as {
    process?: { getBuiltinModule?: (id: string) => unknown };
  };
  const module =
    typeof host.process?.getBuiltinModule === "function"
      ? host.process.getBuiltinModule(id)
      : undefined;
  if (module === undefined) {
    throw new Error(
      `${feature} needs ${id}, which this runtime does not provide (browsers and Cloudflare Workers without nodejs_compat do not).`,
    );
  }
  return module as T;
}

/** `node:fs`, or a clear error naming `feature`. */
export const nodeFs = (feature: string): Fs => builtin<Fs>("node:fs", feature);

/** `node:fs/promises`, or a clear error naming `feature`. */
export const nodeFsPromises = (feature: string): FsPromises =>
  builtin<FsPromises>("node:fs/promises", feature);

/** `node:os`, or a clear error naming `feature`. */
export const nodeOs = (feature: string): Os => builtin<Os>("node:os", feature);

/** `node:path`, or a clear error naming `feature`. */
export const nodePath = (feature: string): Path =>
  builtin<Path>("node:path", feature);
