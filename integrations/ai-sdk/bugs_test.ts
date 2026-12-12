/** Regression tests for bugs found by review, one per bug. */
import { test } from "bun:test";
import { generateText, jsonSchema, tool } from "ai";
import { Engine } from "../../mod.ts";
import { assertEquals } from "../../tests/assert.ts";
import { normalizeWord } from "./matching.ts";
import { createSyzygy } from "./mod.ts";
import { lex, read, rewrite } from "./rewrite.ts";
import { BUILT_IN_PARSERS } from "./router.ts";
import { MATH_READER, NUMBER_WORDS, SYNTH_READER } from "./rules.ts";

const engine = Engine.fromDocuments([
  { id: "x", text: "nothing relevant here" },
]);
const model = createSyzygy({ engine })();

async function callWith(schema: object, prompt: string) {
  const t = tool({
    description: "Record a value.",
    inputSchema: jsonSchema(schema as never),
    execute: () => "ok",
  });
  return (
    (await generateText({ model, tools: { record: t }, prompt })).steps[0]
      .toolCalls[0]?.input ?? null
  );
}

test("a long request with no math routes quickly", () => {
  const request = Array.from({ length: 1200 }, (_, i) => `word${i % 50}`).join(
    " ",
  );
  const started = performance.now();
  assertEquals(BUILT_IN_PARSERS.exactMath(request), null);
  assertEquals(BUILT_IN_PARSERS.synthesizeFunction(request), null);
  const ms = performance.now() - started;
  if (ms > 2000) throw new Error(`took ${ms.toFixed(0)}ms`);
});

test("several system messages keep separate documents", async () => {
  const result = await model.doGenerate({
    prompt: [
      {
        role: "system",
        content: "one two three. four five six. seven eight nine.",
      },
      { role: "system", content: "alpha" },
      { role: "user", content: [{ type: "text", text: "one two three." }] },
    ],
  });
  const text = result.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
  if (text.includes(".seven")) throw new Error(`words glued: ${text}`);
  if (!text.includes("four five six. seven"))
    throw new Error(`unexpected continuation: ${text}`);
});

test("negative example outputs", () => {
  const examples = (r: string) => read(r, SYNTH_READER)?.canonical ?? null;
  assertEquals(examples("[1,2] -> -3"), "[1,2] -> -3");
  assertEquals(examples("f([1,2]) = -3"), "[1,2] -> -3");
  assertEquals(examples("[1,2] -> 3, [3] -> -1"), "[1,2] -> 3 ; [3] -> -1");
});

test("numbers with thousands separators, leading decimals and signs", () => {
  const value = (r: string) => read(r, MATH_READER)?.value ?? null;
  assertEquals(value("what is 1,000 plus 5?"), "1005");
  assertEquals(value("what is .5 times 2"), "1");
  assertEquals(value("what is 7 - -3"), "10");
  assertEquals(value("5-3"), "2");
});

const countSchema = {
  type: "object",
  properties: { count: { type: "integer" } },
  required: ["count"],
};

test("an integer is a whole number, not part of one", async () => {
  assertEquals(await callWith(countSchema, "record count 3.5 please"), null);
  assertEquals(
    await callWith(countSchema, "record count for COVID-19 cases as 4"),
    { count: 4 },
  );
  assertEquals(await callWith(countSchema, "record count -2"), { count: -2 });
});

test("number arrays: empty and trailing comma", async () => {
  const schema = {
    type: "object",
    properties: { numbers: { type: "array", items: { type: "number" } } },
    required: ["numbers"],
  };
  assertEquals(await callWith(schema, "record numbers []"), { numbers: [] });
  assertEquals(await callWith(schema, "record numbers [1, 2, ]"), {
    numbers: [1, 2],
  });
});

test("apostrophes are not quotes", async () => {
  const schema = {
    type: "object",
    properties: { note: { type: "string" } },
    required: ["note"],
  };
  assertEquals(await callWith(schema, "record: don't forget the 'budget'"), {
    note: "budget",
  });
  const input = (await callWith(
    schema,
    "record Bob's and Alice's meeting",
  )) as { note: string } | null;
  if (input && input.note.startsWith("s and"))
    throw new Error(`apostrophe read as a quote: ${input.note}`);
});

test("plurals of words ending in -se, -ce and -ze", () => {
  for (const [plural, singular] of [
    ["databases", "database"],
    ["cases", "case"],
    ["responses", "response"],
    ["exercises", "exercise"],
    ["prices", "price"],
    ["boxes", "box"],
    ["classes", "class"],
  ]) {
    assertEquals(normalizeWord(plural), normalizeWord(singular), plural);
  }
});

test("a nullable type is filled as its non-null type", async () => {
  const schema = {
    type: "object",
    properties: { count: { type: ["null", "integer"] } },
    required: ["count"],
  };
  assertEquals(await callWith(schema, "record count 7"), { count: 7 });
});

test("adjacent number words stay separate unless they form one number", () => {
  const texts = (r: string) =>
    rewrite(lex(r), [NUMBER_WORDS])
      .map((p) => p.text)
      .join(" ");
  assertEquals(texts("one two"), "1 2");
  assertEquals(texts("twenty one"), "21");
  assertEquals(texts("twenty-one forty"), "21 40");
  assertEquals(texts("three hundred and five"), "305");
  assertEquals(texts("twelve hundred"), "1200");
  assertEquals(texts("two thousand twenty four"), "2024");
  assertEquals(texts("eleven twelve"), "11 12");
  assertEquals(texts("ten and five"), "10 and 5");
  assertEquals(texts("one hundred and"), "100 and");
});

test("a nested list is one piece", () => {
  assertEquals(
    lex("[[1],[2, 3]] -> 3").map((p) => p.text),
    ["[[1],[2,3]]", "->", "3"],
  );
  assertEquals(read("[[1],[2]] -> 2", SYNTH_READER), null);
});
