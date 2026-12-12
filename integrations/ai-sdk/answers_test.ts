import { test } from "bun:test";
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Prompt,
} from "@ai-sdk/provider";
import { generateText, isStepCount, jsonSchema, tool } from "ai";
import { Engine } from "../../mod.ts";
import { assertEquals } from "../../tests/assert.ts";
import {
  type AnswerStrategy,
  canonicalJson,
  DEFAULT_ANSWER_STRATEGIES,
} from "./answers.ts";
import { createSyzygy, type SyzygyProviderSettings } from "./provider.ts";
import { syzygyTools } from "./tools.ts";

const engine = Engine.fromDocuments([
  { id: "a", text: "the tide comes in over the flats" },
]);

/** An answer turn for one result of `toolName`, called with `input`, returning `output`. */
async function answerFor(
  toolName: string,
  input: unknown,
  output: unknown,
  request: string,
  options: {
    settings?: Partial<SyzygyProviderSettings>;
    tools?: LanguageModelV4CallOptions["tools"];
  } = {},
) {
  const prompt: LanguageModelV4Prompt = [
    { role: "user", content: [{ type: "text", text: request }] },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "c1", toolName, input }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName,
          output:
            typeof output === "string"
              ? { type: "text", value: output }
              : { type: "json", value: output as never },
        },
      ],
    },
  ];
  const model = createSyzygy({ engine, ...options.settings })();
  const result = await model.doGenerate({ prompt, tools: options.tools });
  const part = result.content[0] as unknown as {
    text: string;
    citations: {
      source: {
        id: string;
        providerMetadata: { syzygy: { start: number; end: number } };
      };
    }[];
  };
  const meta = result.providerMetadata!.syzygy as {
    answers: { strategy: string }[];
    documents: Record<string, string>;
  };
  // Every citation copies its document exactly, unless the value had to be
  // escaped in JSON.
  for (const c of (part.citations ?? []) as unknown as {
    source: {
      id: string;
      providerMetadata: { syzygy: { start: number; end: number } };
    };
    citedText: string;
    startIndex: number;
    endIndex: number;
  }[]) {
    const { start, end } = c.source.providerMetadata.syzygy;
    assertEquals(
      meta.documents[c.source.id].slice(start, end),
      c.citedText,
      c.source.id,
    );
    assertEquals(part.text.slice(c.startIndex, c.endIndex), c.citedText);
  }
  return {
    text: part.text,
    strategy: meta.answers[0].strategy,
    ids: part.citations.map((c) => c.source.id),
  };
}

const fn = (name: string, answer?: string) => ({
  type: "function" as const,
  name,
  inputSchema: { type: "object" as const },
  providerOptions: answer ? { syzygy: { answer } } : undefined,
});

test("built-in templates for syzygy's own tools", async () => {
  const math = await answerFor(
    "exactMath",
    { expression: "2/3 + 5/7" },
    {
      expression: "2/3 + 5/7",
      exact: "29/21",
      decimal: 1.38,
    },
    "what is 2/3 + 5/7",
  );
  assertEquals(math.text, "2/3 + 5/7 = 29/21");
  assertEquals(math.ids, [
    "tool:exactMath",
    "template:exactMath",
    "tool:exactMath",
  ]);
  const synth = await answerFor(
    "synthesizeFunction",
    {},
    {
      refused: false,
      program: "sum(e)",
      code: "(xs) => 0",
      examplesChecked: 2,
    },
    "q",
  );
  assertEquals(synth.text, "sum(e)");
});

test("a tool's template: result fields, input fields and fixed words", async () => {
  const r = await answerFor(
    "weather",
    { city: "Lisbon" },
    { temperatureC: 21, conditions: "sunny" },
    "weather?",
    {
      tools: [
        fn("weather", "{input.city}: {temperatureC}°C and {conditions}."),
      ],
    },
  );
  assertEquals(r.text, "Lisbon: 21°C and sunny.");
  assertEquals(r.strategy, "template");
  assertEquals(r.ids, [
    "input:weather",
    "template:weather",
    "tool:weather",
    "template:weather",
    "tool:weather",
    "template:weather",
  ]);
});

test("template priority: the tool's own, then settings, then built-in", async () => {
  const output = { expression: "1 + 1", exact: "2", decimal: 2 };
  const settings = { answerTemplates: { exactMath: "it is {exact}" } };
  assertEquals(
    (await answerFor("exactMath", {}, output, "q", { settings })).text,
    "it is 2",
  );
  assertEquals(
    (
      await answerFor("exactMath", {}, output, "q", {
        settings,
        tools: [fn("exactMath", "{exact}!")],
      })
    ).text,
    "2!",
  );
});

test("a placeholder with no value drops the template", async () => {
  const r = await answerFor("t", {}, { text: "fallback text" }, "q", {
    tools: [fn("t", "{missing} here")],
  });
  assertEquals(r.text, "fallback text");
  assertEquals(r.strategy, "text field");
});

test("fallback order without a template", async () => {
  // Fields named like the request.
  const relevant = await answerFor(
    "t",
    {},
    { city: "Oslo", temperature: 4, wind: 7 },
    "what's the temperature?",
  );
  assertEquals([relevant.strategy, relevant.text], ["relevant fields", "4"]);
  // Several relevant fields: key: value lines, keys and values cited.
  const two = await answerFor(
    "t",
    {},
    { temperature: 4, wind: 7, city: "Oslo" },
    "temperature and wind",
  );
  assertEquals(two.text, "temperature: 4\nwind: 7");
  // Otherwise the first scalar.
  const first = await answerFor("t", {}, { nested: { a: 1 }, count: 3 }, "q");
  assertEquals([first.strategy, first.text], ["first scalar", "3"]);
  // Otherwise key: value lines.
  const lines = await answerFor("t", {}, { a: [1, 2], b: { c: 1 } }, "q");
  assertEquals(lines.text, 'a: [1,2]\nb: {"c":1}');
  // A plain text result is copied whole.
  assertEquals((await answerFor("t", {}, "just text", "q")).text, "just text");
});

test("refusals and errors are answered as what they are, never templated", async () => {
  const refused = await answerFor(
    "synthesizeFunction",
    {},
    { refused: true, reason: "no-fit" },
    "q",
  );
  assertEquals(
    [refused.strategy, refused.text],
    ["failure", "refused: true\nreason: no-fit"],
  );
  const error = await answerFor(
    "exactMath",
    {},
    { error: "division by zero" },
    "q",
  );
  assertEquals(error.text, "error: division by zero");
});

test("a custom strategy goes in front of the defaults", async () => {
  const percent: AnswerStrategy = {
    name: "percent",
    answer: (c) => {
      const part = c.result.values.get("ratio");
      if (typeof part !== "number") return null;
      const [start, end] = c.result.at.get("ratio")!;
      return [
        { text: String(part), source: { id: c.resultId, start, end } },
        { text: " (ratio)", source: null },
      ];
    },
  };
  const r = await answerFor("t", {}, { ratio: 0.25 }, "q", {
    settings: { answerStrategies: [percent, ...DEFAULT_ANSWER_STRATEGIES] },
  });
  assertEquals(
    [r.strategy, r.text, r.ids],
    ["percent", "0.25 (ratio)", ["tool:t"]],
  );
});

test("canonical JSON: sorted keys, positions of every value", () => {
  const doc = canonicalJson({ b: "x", a: [1, { c: true }] });
  assertEquals(doc.text, '{"a":[1,{"c":true}],"b":"x"}');
  const slice = (path: string) => doc.text.slice(...doc.at.get(path)!);
  assertEquals([slice("a.0"), slice("a.1.c"), slice("b")], ["1", "true", "x"]);
});

test("end to end through generateText", async () => {
  const result = await generateText({
    model: createSyzygy({ engine })(),
    tools: syzygyTools(engine),
    stopWhen: isStepCount(2),
    prompt: "what is two thirds plus five sevenths",
  });
  assertEquals(result.text, "2/3 + 5/7 = 29/21");
});

test("a developer tool with a template, end to end", async () => {
  const weather = tool({
    description: "Get the current weather for a city.",
    inputSchema: jsonSchema<{ city: string }>({
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    }),
    providerOptions: { syzygy: { answer: "{input.city}: {temperatureC}°C" } },
    execute: () => ({ temperatureC: 21 }),
  });
  const result = await generateText({
    model: createSyzygy({ engine })(),
    tools: { weather },
    stopWhen: isStepCount(2),
    prompt: "what's the weather in Lisbon?",
  });
  assertEquals(result.text, "Lisbon: 21°C");
});
