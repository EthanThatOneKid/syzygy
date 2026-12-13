// Web smoke test: what must work with no Node built-ins, in a browser or a
// Cloudflare Worker. Imports the installed package by name. A bundler packs
// it into a page (smoke-browser.mjs) or a Worker (smoke-worker.mjs); both
// call `smoke()` and report what it returns.
import {
  buildShards,
  createHandler,
  Engine,
  evaluateMath,
  fetchPages,
  parseSynthSpec,
  selectCodeRunner,
  ShardedStore,
  Store,
  synthesize,
  verifyCode,
} from "syzygy";
import { createSyzygy } from "syzygy/ai-sdk";
import { generateText } from "ai";

const docs = [
  {
    id: "notes.md",
    text: "The lighthouse keeper writes the depth of the water in a leather book every morning.",
  },
  { id: "tides.md", text: "The tide comes in over the wet sand at dusk." },
];

export async function smoke() {
  const engine = Engine.fromDocuments(docs);

  const direct = engine.generate("The lighthouse keeper");
  assertCited(direct.spans, (s) => s.source, "engine.generate");

  // In-memory stores: bytes round trip and shards, no file system.
  const store = engine.stores[0];
  const copy = Store.fromBytes(store.toBytes());
  assert(copy.tokenCount === store.tokenCount, "Store bytes lost tokens");
  const sharded = new ShardedStore(buildShards("corpus", docs, 12));
  const fromShards = new Engine([sharded]).generate("The tide comes");
  assertCited(fromShards.spans, (s) => s.source, "ShardedStore");

  assert(evaluateMath("1/3 + 1/6")?.exact === "1/2", "evaluateMath failed");
  assert(
    synthesize(parseSynthSpec("[1,2,3] -> 6; [4,5] -> 9"))?.program,
    "synthesize found no program",
  );

  const handler = createHandler(engine);
  const health = await handler(new Request("http://x/health"));
  assert((await health.json()).ok === true, "createHandler /health failed");
  const generated = await handler(
    new Request("http://x/generate", {
      method: "POST",
      body: JSON.stringify({ prompt: "The tide comes" }),
    }),
  );
  assertCited((await generated.json()).spans, (s) => s.source, "/generate");

  // The web lane, over a fake fetch so no network is needed. The fake
  // builds a Request from the init syzygy passes, so a runtime that rejects
  // a field in it (Workers and `credentials`) fails here.
  const fakeFetch = async (url, init) => {
    new Request(url, init);
    return new Response(
      "<title>Ferry</title><p>The ferry leaves at noon.</p>",
      {
        headers: { "content-type": "text/html" },
      },
    );
  };
  const web = await fetchPages(["https://example.com/ferry"], {
    fetch: fakeFetch,
  });
  const page = web.pages[0];
  assert(page?.text === "The ferry leaves at noon.", "fetchPages text");
  // No resolver here: only IP literals and localhost are checked.
  assert(page.addressCheck === "hostname", "fetchPages addressCheck");
  const fromWeb = engine.generate("The ferry leaves", {
    webDocuments: web.documents,
  });
  assert(
    fromWeb.spans.length > 0 &&
      fromWeb.spans.every(
        (s) =>
          s.source.document === page.finalUrl &&
          page.text.slice(s.source.start, s.source.end) === s.quote,
      ),
    "web spans must cite the page",
  );
  const blocked = await fetchPages(["http://127.0.0.1/"], { fetch: fakeFetch });
  assert(blocked.errors[0]?.code === "blocked-address", "loopback not blocked");

  const result = await generateText({
    model: createSyzygy({ engine })(),
    prompt: "The lighthouse keeper",
  });
  const spans = result.providerMetadata?.syzygy?.spans ?? [];
  assert(result.text.length > 0, "generateText returned no text");
  assertCited(spans, (s) => s, "generateText");

  // File, process and mmap features fail with an error that names what is
  // missing, not at import.
  await expectError(() => store.save("x.syz"), /Store.save needs node:fs/);
  await expectError(() => Store.load("x.syz"), /needs node:fs/);
  await expectError(() => Store.load("x.syz", { mmap: true }), /needs Bun/);
  await expectError(() => sharded.save("dir"), /needs node:fs/);
  const candidate = {
    code: "",
    language: "ts",
    source: { document: "x", start: 0, end: 0 },
    relevance: 0,
  };
  await expectError(() => verifyCode([candidate], []), /needs Bun/);
  await expectError(() => selectCodeRunner(), /needs Bun/);

  return {
    generate: direct.text,
    generateText: result.text,
    citedSpans: spans.length,
    quote: spans[0].quote,
    document: spans[0].document,
  };
}

// Every span must quote its document exactly at the cited offsets.
function assertCited(spans, sourceOf, label) {
  assert(spans?.length > 0, `${label} returned no cited spans`);
  for (const span of spans) {
    const { document, start, end } = sourceOf(span);
    const text = docs.find((d) => d.id === document)?.text;
    assert(
      text?.slice(start, end) === span.quote,
      `${label}: span does not quote ${document} at ${start}-${end}`,
    );
  }
}

async function expectError(fn, pattern) {
  let error;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  assert(
    pattern.test(String(error)),
    `expected an error matching ${pattern}, got ${error}`,
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
