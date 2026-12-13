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
/** The one `node:dns/promises` function the web lane uses. */
export interface DnsLookup {
    lookup(hostname: string, options: {
        all: true;
        verbatim?: boolean;
    }): Promise<{
        address: string;
        family: number;
    }[]>;
}
/** `node:fs`, or a clear error naming `feature`. */
export declare const nodeFs: (feature: string) => Fs;
/** `node:fs/promises`, or a clear error naming `feature`. */
export declare const nodeFsPromises: (feature: string) => FsPromises;
/** `node:os`, or a clear error naming `feature`. */
export declare const nodeOs: (feature: string) => Os;
/** `node:path`, or a clear error naming `feature`. */
export declare const nodePath: (feature: string) => Path;
/** `node:dns/promises`, or undefined where the runtime has no resolver. */
export declare const nodeDnsPromises: () => DnsLookup | undefined;
export {};
