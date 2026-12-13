// Packaging smoke test: imports the package by name, the way an installed
// consumer does, on Node, Bun or Deno. CI copies it into a fresh project
// that installed syzygy from GitHub. Deno needs
// --allow-read --allow-write --allow-env --allow-sys (the last two for `ai`).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const runtime =
  typeof Deno !== "undefined"
    ? "deno"
    : typeof Bun !== "undefined"
      ? "bun"
      : "node";

const docs = [
  {
    id: "notes.md",
    text: "The lighthouse keeper writes the depth of the water in a leather book every morning.",
  },
  { id: "tides.md", text: "The tide comes in over the wet sand at dusk." },
];
const engine = Engine.fromDocuments(docs);

const direct = engine.generate("The lighthouse keeper");
assert(direct.spans.length > 0, "engine.generate returned no spans");
assert(
  evaluateMath("1/3 + 1/6")?.exact === "1/2",
  "evaluateMath gave the wrong answer",
);
assert(
  synthesize(parseSynthSpec("[1,2,3] -> 6; [4,5] -> 9"))?.program,
  "synthesize found no program",
);

// Store and ShardedStore round-trip through the file system.
const dir = await mkdtemp(join(tmpdir(), "syzygy-smoke-"));
try {
  const store = engine.stores[0];
  await store.save(join(dir, "one.syz"));
  const loaded = await Store.load(join(dir, "one.syz"));
  assert(loaded.tokenCount === store.tokenCount, "Store load lost tokens");
  const paths = await new ShardedStore(buildShards("corpus", docs, 12)).save(
    dir,
  );
  const sharded = await ShardedStore.load(paths);
  assert(
    new Engine([sharded]).generate("The tide comes").spans.length > 0,
    "ShardedStore load gave no spans",
  );
  if (runtime !== "bun") {
    const error = await Store.load(join(dir, "one.syz"), { mmap: true }).then(
      () => null,
      (e) => e,
    );
    assert(/needs Bun/.test(String(error)), "mmap should fail clearly");
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}

const handler = createHandler(engine);
const health = await handler(new Request("http://x/health"));
assert((await health.json()).ok === true, "createHandler /health failed");

// The web lane over a fake fetch: no network. A public IP literal needs no
// DNS; loopback is refused before any request.
const fakeFetch = async () =>
  new Response("The ferry leaves at noon.", {
    headers: { "content-type": "text/plain" },
  });
const web = await fetchPages(
  ["http://93.184.216.34/ferry", "http://127.0.0.1/"],
  {
    fetch: fakeFetch,
  },
);
assert(web.pages[0]?.text === "The ferry leaves at noon.", "fetchPages text");
assert(web.errors[0]?.code === "blocked-address", "loopback not blocked");

const syzygy = createSyzygy({ engine });
const result = await generateText({
  model: syzygy(),
  prompt: "The lighthouse keeper",
});
const spans = result.providerMetadata?.syzygy?.spans ?? [];
assert(result.text.length > 0, "generateText returned no text");
assert(spans.length > 0, "generateText returned no cited spans");

if (runtime !== "bun") {
  const candidate = {
    code: "",
    language: "ts",
    source: { document: "x", start: 0, end: 0 },
    relevance: 0,
  };
  const error = await verifyCode([candidate], []).catch((e) => e);
  assert(/needs Bun/.test(String(error)), "verifyCode should need Bun");
  let thrown;
  try {
    selectCodeRunner();
  } catch (e) {
    thrown = e;
  }
  assert(/needs Bun/.test(String(thrown)), "selectCodeRunner should need Bun");
}

console.log(
  `ok (${runtime}): ${JSON.stringify(
    result.text,
  )} with ${spans.length} cited span(s)`,
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
