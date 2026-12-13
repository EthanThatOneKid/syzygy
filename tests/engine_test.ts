import { test } from "bun:test";
import { createHandler, Engine, Store } from "../mod.ts";
import { assert, assertEquals } from "./assert.ts";

const DOCS = [
  {
    id: "tides.md",
    text:
      "The tide comes in over the wet sand and fills the footprints. " +
      "The tide comes in over the dark rocks and lifts the boats. " +
      "When the tide goes out, the channels narrow to ribbons of mud.",
  },
  {
    id: "garden.md",
    text:
      "In the spring the gardener turns the soil and sows the beans. " +
      "In the summer the gardener waters the beans before the heat.",
  },
];

test("engine continues a prompt from the corpus with provenance", () => {
  const engine = Engine.fromDocuments(DOCS);
  const result = engine.generate("The tide comes in over", {
    maxTokens: 24,
  });
  assert(!result.refused);
  assert(result.text.length > 0);
  assert(result.spans.length > 0);
  for (const span of result.spans) {
    const doc = DOCS.find((d) => d.id === span.source.document);
    assert(doc, `unknown source document ${span.source.document}`);
    assertEquals(
      doc.text.slice(span.source.start, span.source.end),
      span.quote,
    );
    assert(span.matchLength >= 2);
    assert(Number.isFinite(span.score));
  }
});

test("engine refuses when the corpus does not cover the prompt", () => {
  const engine = Engine.fromDocuments(DOCS);
  const result = engine.generate("Quantum chromodynamics lattice gauge");
  assert(result.refused);
  assertEquals(result.text, "");
  assertEquals(result.stopReason, "insufficient-coverage");
});

test("context documents are copied from and cited", () => {
  const engine = Engine.fromDocuments(DOCS);
  const result = engine.generate("The lighthouse keeper writes", {
    maxTokens: 20,
    contextDocuments: [
      {
        id: "notes.md",
        text:
          "The lighthouse keeper writes the depth of the water " +
          "in a leather book every morning.",
      },
    ],
  });
  assert(!result.refused);
  assert(
    result.spans.some((span) => span.source.store === "context"),
    "expected at least one span copied from the context store",
  );
  assert(
    result.spans.every(
      (span) => span.source.store !== "context" || span.heads.copy === 1,
    ),
  );
});

test("sampled generation is reproducible for a seed", () => {
  const engine = Engine.fromDocuments(DOCS);
  const options = { maxTokens: 30, temperature: 0.8, seed: 7 };
  const first = engine.generate("The tide comes in over", options);
  const second = engine.generate("The tide comes in over", options);
  assertEquals(first.text, second.text);
  assertEquals(
    first.spans.map((s) => s.quote),
    second.spans.map((s) => s.quote),
  );
});

test("engine respects maxTokens", () => {
  const engine = Engine.fromDocuments(DOCS);
  const result = engine.generate("The tide comes in over", {
    maxTokens: 5,
  });
  const tokens = result.spans.reduce(
    (sum, span) => sum + span.text.split(/\s+/).filter(Boolean).length,
    0,
  );
  assert(tokens <= 6, `emitted roughly ${tokens} tokens for maxTokens=5`);
});

test("greedy prefers the longest match over a more frequent backoff span", () => {
  const engine = Engine.fromDocuments([
    { id: "a", text: "The tide comes in over the wet sand." },
    {
      id: "b",
      text:
        "The hills roll. Birds fly over the hills. Wind blows over the hills. " +
        "Rain falls over the hills. Snow lies over the hills.",
    },
  ]);
  const result = engine.generate("By the hills the tide comes in over the", {
    maxTokens: 3,
  });
  assertEquals(result.text, "wet sand.");
  assertEquals(result.spans[0].heads.continuity, 1);
});

test("greedy backs off when the longest match would repeat itself", () => {
  const engine = Engine.fromDocuments([
    { id: "c", text: "A cat naps. A cat naps. A cat naps." },
    { id: "d", text: "cat naps. A cat naps. A dog barks." },
  ]);
  const result = engine.generate("A cat naps.", { maxTokens: 8 });
  assertEquals(result.text, "A cat naps. A dog barks.");
  assert(
    result.spans[1].heads.continuity < 1,
    "second span should come from a backoff level",
  );
});

test("HTTP handler serves health and generate", async () => {
  const handler = createHandler(Engine.fromDocuments(DOCS));

  const health = await handler(new Request("http://localhost/health"));
  assertEquals(health.status, 200);
  const healthBody = await health.json();
  assertEquals(healthBody.ok, true);
  assert(healthBody.tokens > 0);

  const generated = await handler(
    new Request("http://localhost/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "The tide comes in over" }),
    }),
  );
  assertEquals(generated.status, 200);
  const body = await generated.json();
  assert(typeof body.text === "string" && body.text.length > 0);
  assert(Array.isArray(body.spans) && body.spans.length > 0);

  const bad = await handler(
    new Request("http://localhost/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "" }),
    }),
  );
  assertEquals(bad.status, 400);

  const missing = await handler(new Request("http://localhost/nope"));
  assertEquals(missing.status, 404);
});

test("output is the source's own text: numbers and decimals stay exact", () => {
  const engine = Engine.fromDocuments([
    {
      id: "m.md",
      text: "The ratio works out to 29/21 and the distance to 8.04672 km in the end.",
    },
  ]);
  const result = engine.generate("The ratio works out", { maxTokens: 20 });
  assert(result.text.includes("29/21"), result.text);
  assert(result.text.includes("8.04672"), result.text);
  assert(
    !result.text.includes("29 / 21") && !result.text.includes("8. 04672"),
    result.text,
  );
});

test("a quote across a line break is emitted with the whitespace collapsed", () => {
  const text =
    "The tide comes in over the wet sand and fills the footprints one by one. The\n" +
    "tide comes in over the dark rocks and lifts the boats in the harbor.";
  const engine = Engine.fromDocuments([{ id: "t.md", text }]);
  const result = engine.generate("the wet sand and fills", { maxTokens: 40 });
  assert(!result.text.includes("\n"), JSON.stringify(result.text));
  let cursor = 0;
  for (const span of result.spans) {
    // Each span's text is its quote with whitespace collapsed...
    assertEquals(span.text, span.quote.replace(/\s+/g, " ").trim());
    assertEquals(text.slice(span.source.start, span.source.end), span.quote);
    // ...and appears verbatim, in order, in the output.
    const at = result.text.indexOf(span.text, cursor);
    assert(at >= 0, `span ${JSON.stringify(span.text)} not found in output`);
    cursor = at + span.text.length;
  }
  assert(
    result.spans.some((s) => s.quote.includes("\n")),
    "test needs a quote that spans a line break",
  );
});

test("store.locate maps an occurrence to its document and token", () => {
  const store = new Store("s", [
    { id: "a", text: "one two three" },
    { id: "b", text: "four two three" },
  ]);
  const found = store
    .occurrences(["two", "three"])
    .map((p) => store.locate(p))
    .sort((x, y) => x!.document.localeCompare(y!.document));
  assertEquals(found, [
    { document: "a", token: 1 },
    { document: "b", token: 1 },
  ]);
});
