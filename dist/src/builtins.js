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
function builtin(id, feature) {
    const host = globalThis;
    const module = typeof host.process?.getBuiltinModule === "function"
        ? host.process.getBuiltinModule(id)
        : undefined;
    if (module === undefined) {
        throw new Error(`${feature} needs ${id}, which this runtime does not provide (browsers and Cloudflare Workers without nodejs_compat do not).`);
    }
    return module;
}
/** `node:fs`, or a clear error naming `feature`. */
export const nodeFs = (feature) => builtin("node:fs", feature);
/** `node:fs/promises`, or a clear error naming `feature`. */
export const nodeFsPromises = (feature) => builtin("node:fs/promises", feature);
/** `node:os`, or a clear error naming `feature`. */
export const nodeOs = (feature) => builtin("node:os", feature);
/** `node:path`, or a clear error naming `feature`. */
export const nodePath = (feature) => builtin("node:path", feature);
