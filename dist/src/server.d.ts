import type { Engine } from "./engine.ts";
import { type FetchPagesOptions } from "./web.ts";
export interface HandlerOptions {
    /**
     * Turns on the web lane: `/generate` accepts `urls` and fetches them.
     * Off by default, because it lets callers make the server fetch URLs.
     * `true` uses the `fetchPages` defaults, which block private, loopback and
     * link-local addresses; pass options to change the limits.
     */
    web?: boolean | FetchPagesOptions;
}
/**
 * HTTP API over an engine.
 *
 *   GET  /health    -> { ok, stores, tokens, web }
 *   POST /generate  -> { prompt, context?, urls?, maxTokens?, temperature?,
 *                        seed? }
 *
 * The generate response is the full GenerateResult, provenance included.
 * With `urls`, it also has `web: { pages, errors }`: each page's extracted
 * text, which web spans' offsets point into.
 */
export declare function createHandler(engine: Engine, options?: HandlerOptions): (request: Request) => Promise<Response>;
