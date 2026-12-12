import { test } from "bun:test";
import { generateText, isStepCount, jsonSchema, streamText, tool } from "ai";
import { Engine } from "../../mod.ts";
import { assert, assertEquals } from "../../tests/assert.ts";
import { createSyzygy, syzygyTools } from "./mod.ts";

const DOCS = [
  {
    id: "keeper.md",
    text:
      "The keeper of the lighthouse reads the chart every morning and writes the depth of the water " +
      "in a leather book. The keeper of the lighthouse reads the weather every evening.",
  },
  {
    // Line breaks inside a quote: the source has "\n" where the output has " ".
    id: "tides.md",
    text:
      "The tide comes in over the wet sand and fills the footprints one by one. The\n" +
      "tide comes in over the dark rocks and lifts the boats in the harbor.",
  },
];
const engine = Engine.fromDocuments(DOCS);
const syzygy = createSyzygy({ engine });

const weather = tool({
  description: "Get the current weather for a city.",
  inputSchema: jsonSchema<{ city: string }>({
    type: "object",
    properties: { city: { type: "string", description: "City name" } },
    required: ["city"],
  }),
  execute: ({ city }) => ({ text: `${city}: 21°C and sunny.` }),
});

const convert = tool({
  description: "Convert an amount between units.",
  inputSchema: jsonSchema<{ amount: number; from: string; to: string }>({
    type: "object",
    properties: {
      amount: { type: "number" },
      from: { type: "string", enum: ["kilometers", "miles", "meters", "feet"] },
      to: { type: "string", enum: ["kilometers", "miles", "meters", "feet"] },
    },
    required: ["amount", "from", "to"],
  }),
  execute: ({ amount, from, to }) => `${amount} ${from} in ${to}`,
});

test("syzygy calls its own tools and answers from the result", async () => {
  const result = await generateText({
    model: syzygy(),
    tools: syzygyTools(engine),
    stopWhen: isStepCount(3),
    prompt: "what is 2/3 + 5/7?",
  });
  const call = result.steps[0].toolCalls[0];
  assertEquals(call.toolName, "exactMath");
  assertEquals(call.input, { expression: "2/3 + 5/7" });
  assertEquals(result.steps[0].finishReason, "tool-calls");
  assert(
    result.text.includes("29/21"),
    `answer should copy the result: ${result.text}`,
  );
  assertEquals(result.steps.length, 2);

  const text = result.steps[1].content.find(
    (p) => p.type === "text",
  ) as unknown as {
    citations: {
      source: { id: string };
      startIndex: number;
      endIndex: number;
      citedText: string;
    }[];
  };
  assertEquals(text.citations[0].source.id, "tool:exactMath");
  const cited = text.citations[0];
  assertEquals(
    result.text.slice(cited.startIndex, cited.endIndex),
    cited.citedText,
  );
});

test("syzygy routes a request to its own synthesis tool", async () => {
  const result = await generateText({
    model: syzygy(),
    tools: syzygyTools(engine),
    stopWhen: isStepCount(3),
    prompt: "find a function where [1,2,3] -> 14; [4,5] -> 41",
  });
  assertEquals(result.steps[0].toolCalls[0].toolName, "synthesizeFunction");
  assert(result.text.includes("sum(e * e)"), result.text);
});

test("syzygy calls a developer's tool, filling a string from the request", async () => {
  const prompt = "what's the weather in Paris?";
  const result = await generateText({
    model: syzygy(),
    tools: { weather },
    stopWhen: isStepCount(3),
    prompt,
  });
  assertEquals(result.steps[0].toolCalls[0].input, { city: "Paris" });
  assertEquals(result.text, "Paris: 21°C and sunny.");

  // Each argument records where it came from in the request.
  const args = result.steps[0].providerMetadata?.syzygy?.arguments as {
    name: string;
    start: number;
    end: number;
    text: string;
  }[];
  assertEquals(args.length, 1);
  assertEquals(prompt.slice(args[0].start, args[0].end), "Paris");
});

test("syzygy fills numbers and enums by type, in order", async () => {
  const result = await generateText({
    model: syzygy(),
    tools: { weather, convert },
    stopWhen: isStepCount(3),
    prompt: "convert 5 miles to kilometers",
  });
  assertEquals(result.steps[0].toolCalls[0].toolName, "convert");
  assertEquals(result.steps[0].toolCalls[0].input, {
    amount: 5,
    from: "miles",
    to: "kilometers",
  });
  assertEquals(result.text, "5 miles in kilometers");
});

test("syzygy picks the tool that shares words with the request", async () => {
  const result = await generateText({
    model: syzygy(),
    tools: { weather, convert },
    prompt: "weather in Oslo",
  });
  assertEquals(result.steps[0].toolCalls[0].toolName, "weather");
});

test("tool choice: none skips tools; required refuses when nothing fits", async () => {
  const none = await generateText({
    model: syzygy(),
    tools: { weather },
    toolChoice: "none",
    prompt: "the keeper of the lighthouse reads",
  });
  assertEquals(none.steps[0].toolCalls.length, 0);
  assert(none.text.length > 0, "expected text from the corpus");

  // The model refuses rather than inventing a call...
  const direct = await syzygy().doGenerate({
    prompt: [
      { role: "user", content: [{ type: "text", text: "book me a flight" }] },
    ],
    tools: [
      {
        type: "function",
        name: "convert",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    toolChoice: { type: "required" },
  });
  assertEquals(direct.content, []);
  assertEquals(direct.finishReason, { unified: "other", raw: "no-tool-fits" });

  // ...and generateText reports that as a tool-choice violation.
  let error: unknown;
  try {
    await generateText({
      model: syzygy(),
      tools: { convert },
      toolChoice: "required",
      prompt: "book me a flight",
    });
  } catch (e) {
    error = e;
  }
  assert(String(error).includes("tool choice was required"), String(error));
});

for (const [prompt, document] of [
  ["The keeper of the lighthouse reads", "keeper.md"],
  ["the wet sand and fills", "tides.md"],
]) {
  test(`text: copied from ${document}, with native citations that check out`, async () => {
    const result = await generateText({ model: syzygy(), prompt });
    assert(result.text.length > 0, "expected text");
    const part = result.content.find((p) => p.type === "text") as unknown as {
      citations: {
        source: {
          id: string;
          providerMetadata: { syzygy: { start: number; end: number } };
        };
        startIndex: number;
        endIndex: number;
        citedText: string;
      }[];
    };
    assert(part.citations.length > 0, "expected citations");
    const spans = result.providerMetadata?.syzygy?.spans as { text: string }[];
    part.citations.forEach((c, i) => {
      assertEquals(c.source.id, `corpus:${document}`);
      // The source offsets reproduce the quote exactly...
      const { start, end } = c.source.providerMetadata.syzygy;
      assertEquals(
        DOCS.find((d) => d.id === document)!.text.slice(start, end),
        c.citedText,
      );
      // ...and the output offsets reproduce the span as generated.
      assertEquals(result.text.slice(c.startIndex, c.endIndex), spans[i].text);
    });
  });
}

test("refusal: empty text and finish reason other", async () => {
  const result = await generateText({
    model: syzygy(),
    prompt: "quantum chromodynamics predicts",
  });
  assertEquals(result.text, "");
  assertEquals(result.finishReason, "other");
  assertEquals(result.rawFinishReason, "insufficient-coverage");
});

test("the system prompt and earlier messages are cited context", async () => {
  const result = await generateText({
    model: syzygy(),
    system: "The harbor master counts the boats at dawn and again at dusk.",
    messages: [
      { role: "user", content: "hello" },
      {
        role: "assistant",
        content: "The ferry leaves at noon from the north pier.",
      },
      { role: "user", content: "the harbor master counts" },
    ],
  });
  assert(result.text.startsWith("the boats at dawn"), result.text);
  const spans = result.providerMetadata?.syzygy?.spans as {
    store: string;
    document: string;
  }[];
  assertEquals(spans[0].store, "context");
  assertEquals(spans[0].document, "system");
});

test("unsupported settings come back as warnings", async () => {
  const result = await generateText({
    model: syzygy(),
    prompt: "The keeper of the lighthouse reads",
    topP: 0.5,
    stopSequences: ["."],
  });
  const features =
    result.warnings?.map((w) => ("feature" in w ? w.feature : "")) ?? [];
  assert(
    features.includes("topP") && features.includes("stopSequences"),
    JSON.stringify(features),
  );
});

test("streaming: the same text in span-sized deltas, and a streamed tool loop", async () => {
  const generated = await generateText({
    model: syzygy(),
    prompt: "The keeper of the lighthouse reads",
  });
  const streamed = streamText({
    model: syzygy(),
    prompt: "The keeper of the lighthouse reads",
  });
  const deltas: string[] = [];
  for await (const delta of streamed.textStream) deltas.push(delta);
  assertEquals(deltas.join(""), generated.text);
  assert(
    deltas.length > 1,
    `expected one delta per span, got ${deltas.length}`,
  );

  const loop = streamText({
    model: syzygy(),
    tools: { weather },
    stopWhen: isStepCount(3),
    prompt: "what's the weather in Lima?",
  });
  assertEquals(await loop.text, "Lima: 21°C and sunny.");
  const steps = await loop.steps;
  assertEquals(steps[0].toolCalls[0].input, { city: "Lima" });
});
