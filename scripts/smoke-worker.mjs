// Cloudflare Worker smoke test: runs smoke-web.mjs on each request.
// smoke-worker.jsonc configures it with no nodejs_compat flag.
import { smoke } from "./smoke-web.mjs";

export default {
  async fetch() {
    try {
      return Response.json({ ok: true, ...(await smoke()) });
    } catch (error) {
      return Response.json(
        { ok: false, error: String(error?.stack ?? error) },
        { status: 500 },
      );
    }
  },
};
