import type { Engine } from "./engine.ts";
/**
 * HTTP API over an engine.
 *
 *   GET  /health    -> { ok, stores, tokens }
 *   POST /generate  -> { prompt, context?, maxTokens?, temperature?, seed? }
 *
 * The generate response is the full GenerateResult, provenance included.
 */
export declare function createHandler(engine: Engine): (request: Request) => Promise<Response>;
