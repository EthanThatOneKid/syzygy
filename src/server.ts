import type { Engine } from "./engine.ts";
import type { SourceDocument } from "./store.ts";

/**
 * HTTP API over an engine.
 *
 *   GET  /health    -> { ok, stores, tokens }
 *   POST /generate  -> { prompt, context?, maxTokens?, temperature?, seed? }
 *
 * The generate response is the full GenerateResult, provenance included.
 */
export function createHandler(
  engine: Engine,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({
        ok: true,
        stores: engine.stores.map((store) => store.name),
        tokens: engine.tokenCount,
      });
    }

    if (url.pathname === "/generate" && request.method === "POST") {
      let body: {
        prompt?: unknown;
        context?: unknown;
        maxTokens?: unknown;
        temperature?: unknown;
        seed?: unknown;
      };
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: "body must be JSON" }, { status: 400 });
      }
      if (typeof body.prompt !== "string" || body.prompt.trim() === "") {
        return Response.json(
          { error: "prompt must be a non-empty string" },
          { status: 400 },
        );
      }
      const contextDocuments: SourceDocument[] | undefined =
        typeof body.context === "string" && body.context.trim() !== ""
          ? [{ id: "context", text: body.context }]
          : undefined;
      const result = engine.generate(body.prompt, {
        contextDocuments,
        maxTokens: numberOrUndefined(body.maxTokens),
        temperature: numberOrUndefined(body.temperature),
        seed: numberOrUndefined(body.seed),
      });
      return Response.json(result);
    }

    return Response.json({ error: "not found" }, { status: 404 });
  };
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
