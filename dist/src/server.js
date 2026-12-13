import { fetchPages } from "./web.js";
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
export function createHandler(engine, options = {}) {
    const web = options.web === true ? {} : options.web === false ? undefined : options.web;
    return async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/health" && request.method === "GET") {
            return Response.json({
                ok: true,
                stores: engine.stores.map((store) => store.name),
                tokens: engine.tokenCount,
                web: web !== undefined,
            });
        }
        if (url.pathname === "/generate" && request.method === "POST") {
            let body;
            try {
                body = await request.json();
            }
            catch {
                return Response.json({ error: "body must be JSON" }, { status: 400 });
            }
            if (typeof body.prompt !== "string" || body.prompt.trim() === "") {
                return Response.json({ error: "prompt must be a non-empty string" }, { status: 400 });
            }
            const contextDocuments = typeof body.context === "string" && body.context.trim() !== ""
                ? [{ id: "context", text: body.context }]
                : undefined;
            let pages;
            if (body.urls !== undefined) {
                if (!Array.isArray(body.urls) ||
                    body.urls.length === 0 ||
                    !body.urls.every((url) => typeof url === "string")) {
                    return Response.json({ error: "urls must be a non-empty array of strings" }, { status: 400 });
                }
                if (web === undefined) {
                    return Response.json({ error: "the web lane is off on this server (--allow-web)" }, { status: 403 });
                }
                try {
                    pages = await fetchPages(body.urls, web);
                }
                catch (error) {
                    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
                }
                if (pages.pages.length === 0) {
                    return Response.json({ error: "no URL could be fetched", errors: pages.errors }, { status: 502 });
                }
            }
            const result = engine.generate(body.prompt, {
                contextDocuments,
                webDocuments: pages?.documents,
                maxTokens: numberOrUndefined(body.maxTokens),
                temperature: numberOrUndefined(body.temperature),
                seed: numberOrUndefined(body.seed),
            });
            return Response.json(pages
                ? { ...result, web: { pages: pages.pages, errors: pages.errors } }
                : result);
        }
        return Response.json({ error: "not found" }, { status: 404 });
    };
}
function numberOrUndefined(value) {
    return typeof value === "number" && Number.isFinite(value)
        ? value
        : undefined;
}
