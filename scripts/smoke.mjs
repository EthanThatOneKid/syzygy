// Packaging smoke test: imports the package by name, the way an installed
// consumer does. Under Node that resolves to the compiled dist/; under Bun,
// to the .ts source. Run after `npm run build`: node scripts/smoke.mjs
import { Engine, evaluateMath, verifyCode } from "syzygy";
import { createSyzygy } from "syzygy/ai-sdk";
import { generateText } from "ai";

const engine = Engine.fromDocuments([
  {
    id: "notes.md",
    text: "The lighthouse keeper writes the depth of the water in a leather book every morning.",
  },
]);

const direct = engine.generate("The lighthouse keeper");
assert(direct.spans.length > 0, "engine.generate returned no spans");
assert(
  evaluateMath("1/3 + 1/6")?.exact === "1/2",
  "evaluateMath gave the wrong answer",
);

const syzygy = createSyzygy({ engine });
const result = await generateText({
  model: syzygy(),
  prompt: "The lighthouse keeper",
});
const spans = result.providerMetadata?.syzygy?.spans ?? [];
assert(result.text.length > 0, "generateText returned no text");
assert(spans.length > 0, "generateText returned no cited spans");

if (typeof Bun === "undefined") {
  const error = await verifyCode(
    [
      {
        code: "",
        language: "ts",
        source: { document: "x", start: 0, end: 0 },
        relevance: 0,
      },
    ],
    [],
  ).catch((e) => e);
  assert(
    /needs Bun/.test(String(error)),
    "the code lane should fail clearly without Bun",
  );
}

console.log(
  `ok: ${JSON.stringify(result.text)} with ${spans.length} cited span(s)`,
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
