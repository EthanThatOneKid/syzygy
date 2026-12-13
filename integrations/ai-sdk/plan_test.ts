import { test } from "bun:test";
import { generateText, isStepCount, jsonSchema, streamText, tool } from "ai";
import { Engine } from "../../mod.ts";
import { assert, assertEquals } from "../../tests/assert.ts";
import type {
  JSONSchema7,
  JSONValue,
  LanguageModelV4FunctionTool,
} from "@ai-sdk/provider";
import { createSyzygy, syzygyTools } from "./mod.ts";
import { chainCall, planCalls } from "./plan.ts";

const engine = Engine.fromDocuments([
  {
    id: "tides.md",
    text: "The tide comes in over the wet sand and fills the footprints one by one.",
  },
]);
const syzygy = createSyzygy({ engine });

const METERS: Record<string, number> = {
  kilometers: 1000,
  miles: 1609.344,
  meters: 1,
};
const convert = tool({
  description: "Convert an amount between units.",
  inputSchema: jsonSchema<{ amount: number; from: string; to: string }>({
    type: "object",
    properties: {
      amount: { type: "number" },
      from: { type: "string", enum: Object.keys(METERS) },
      to: { type: "string", enum: Object.keys(METERS) },
    },
    required: ["amount", "from", "to"],
  }),
  providerOptions: {
    syzygy: {
      aliases: { km: "kilometers", mi: "miles", m: "meters" },
      result: "value",
      answer: "{value} {unit}",
    },
  },
  execute: ({ amount, from, to }) => ({
    value: (amount * METERS[from]) / METERS[to],
    unit: to,
  }),
});
const tools = { ...syzygyTools(engine), convert };

type Argument = {
  name: string;
  start: number;
  end: number;
  text: string;
  from?: { id: string; start: number; end: number; text: string };
};
type Citation = {
  source: { id: string };
  startIndex: number;
  endIndex: number;
  citedText: string;
};

const run = (prompt: string, steps = 4) =>
  generateText({
    model: syzygy(),
    tools,
    stopWhen: isStepCount(steps),
    prompt,
  });

test("independent asks get one call each in the same step", async () => {
  const request = "convert 10 km to miles and what is 2/3 + 5/7";
  const result = await run(request);
  const calls = result.steps[0].toolCalls;
  assertEquals(
    calls.map((c) => [c.toolName, c.input]),
    [
      ["convert", { amount: 10, from: "kilometers", to: "miles" }],
      ["exactMath", { expression: "2/3 + 5/7" }],
    ],
  );
  assertEquals(result.steps[0].finishReason, "tool-calls");
  // Every argument's position points into the whole request.
  const meta = result.steps[0].providerMetadata?.syzygy as unknown as {
    calls: { toolName: string; arguments: Argument[]; part: object }[];
  };
  assertEquals(meta.calls.length, 2);
  for (const call of meta.calls)
    for (const arg of call.arguments)
      assertEquals(request.slice(arg.start, arg.end), arg.text);
  assertEquals(meta.calls[1].part, { start: 27, end: request.length });

  // The answer joins both answers, in request order, each cited.
  assertEquals(result.steps.length, 2);
  assertEquals(result.text, "6.2137119223733395 miles\n2/3 + 5/7 = 29/21");
  const text = result.steps[1].content.find(
    (p) => p.type === "text",
  ) as unknown as {
    citations: Citation[];
  };
  const ids = new Set(text.citations.map((c) => c.source.id));
  assert(ids.has("tool:convert") && ids.has("tool:exactMath"), [...ids].join());
});

test("each part may use its own separator", async () => {
  for (const request of [
    "what is 3 * 4; convert 5 miles to km",
    "what is 3 * 4? convert 5 miles to km",
    "what is 3 * 4 and then convert 5 miles to km",
    "what is 3 * 4, then convert 5 miles to km",
    "what is 3 * 4 and also convert 5 miles to km",
  ]) {
    const result = await run(request, 1);
    assertEquals(
      result.steps[0].toolCalls.map((c) => c.toolName),
      ["exactMath", "convert"],
      request,
    );
  }
});

test("a request is not split inside one ask or when a part doesn't route", async () => {
  const cases: [string, string[]][] = [
    // "and" inside the arithmetic form, ";" inside the function examples.
    ["add 2 and 3", ["exactMath"]],
    ["find a function where [2,2] -> 4; [3,5] -> 15", ["synthesizeFunction"]],
    // One part routes, the other doesn't: today's single call.
    ["convert 10 km to miles and tell me a joke", ["convert"]],
    ["tell me a joke and then sing a song about the moon", []],
  ];
  for (const [request, expected] of cases) {
    const result = await run(request, 1);
    assertEquals(
      result.steps[0].toolCalls.map((c) => c.toolName),
      expected,
      request,
    );
  }
});

test("a later ask chains on an earlier result, citing it", async () => {
  const request = "what is 2/3 + 5/7, then convert it from km to miles";
  const result = await run(request);
  assertEquals(
    result.steps.map((s) => s.toolCalls.map((c) => [c.toolName, c.input])),
    [
      [["exactMath", { expression: "2/3 + 5/7" }]],
      [
        [
          "convert",
          { amount: 1.380952380952381, from: "kilometers", to: "miles" },
        ],
      ],
      [],
    ],
  );
  assertEquals(result.steps[1].finishReason, "tool-calls");
  const meta = result.steps[1].providerMetadata?.syzygy as unknown as {
    arguments: Argument[];
    documents: Record<string, string>;
  };
  const amount = meta.arguments.find((a) => a.name === "amount")!;
  // The argument stands where "it" was, and its value is copied from the result.
  assertEquals(request.slice(amount.start, amount.end), "it");
  assertEquals(amount.from!.id, "tool:exactMath");
  assertEquals(
    meta.documents["tool:exactMath"].slice(
      amount.from!.start,
      amount.from!.end,
    ),
    "1.380952380952381",
  );
  for (const arg of meta.arguments.filter((a) => !a.from))
    assertEquals(request.slice(arg.start, arg.end), arg.text);

  assertEquals(result.text, "2/3 + 5/7 = 29/21\n0.8580840273753659 miles");
});

test("a chain prefers the exact fraction for more math", async () => {
  const result = await run(
    "what is 2/3 + 5/7 and then multiply the result by 3",
  );
  assertEquals(
    result.steps.flatMap((s) => s.toolCalls.map((c) => c.input)),
    [{ expression: "2/3 + 5/7" }, { expression: "(29/21) * 3" }],
  );
  assert(result.text.endsWith("= 29/7"), result.text);
});

test("a chain needs the request's own words, not just the copied value", async () => {
  // "is 29/21 more than 1" would only repeat the value: no second call.
  const result = await run("what is 2/3 + 5/7 and is that more than 1");
  assertEquals(
    result.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)),
    ["exactMath"],
  );
  assertEquals(result.text, "2/3 + 5/7 = 29/21");
});

test("a chain copies only a value it can name", () => {
  const request = "what is 2/3 + 5/7, then convert it from km to miles";
  const schema = convert.inputSchema as unknown as { jsonSchema: JSONSchema7 };
  const fn = (name: string, result?: string): LanguageModelV4FunctionTool => ({
    type: "function",
    name,
    inputSchema: schema.jsonSchema,
    providerOptions: {
      syzygy: { aliases: { km: "kilometers" }, ...(result ? { result } : {}) },
    },
  });
  const math: LanguageModelV4FunctionTool = {
    type: "function",
    name: "exactMath",
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string" } },
      required: ["expression"],
    },
  };
  const options = { engine };
  const plan = planCalls(request, [math, fn("convert")], options)!;
  assertEquals(plan.length, 2);
  assertEquals(plan[1].reference?.text, "it");
  const chain = (
    toolName: string,
    output: JSONValue,
    tools = [fn("convert")],
  ) =>
    chainCall(
      request,
      plan[1],
      { id: `tool:${toolName}`, toolName, output },
      tools,
      options,
    )?.input ?? null;
  // A scalar result, or an object's only scalar field.
  assertEquals(chain("lookup", 2)?.amount, 2);
  assertEquals(chain("lookup", { n: 2, list: [1] })?.amount, 2);
  // Two scalars and nothing declared: ambiguous, so no call.
  assertEquals(chain("lookup", { n: 2, m: 3 }), null);
  // A declared field picks one.
  assertEquals(
    chain("lookup", { n: 2, m: 3 }, [fn("convert"), fn("lookup", "m")])?.amount,
    3,
  );
  // Errors and refusals are never copied.
  assertEquals(chain("lookup", { error: "out of stock" }), null);
  assertEquals(chain("lookup", { refused: true, reason: "no-fit" }), null);
});

test("streaming sends every call of a step", async () => {
  const result = streamText({
    model: syzygy(),
    tools,
    stopWhen: isStepCount(1),
    prompt: "convert 10 km to miles and what is 2/3 + 5/7",
  });
  assertEquals(
    (await result.toolCalls).map((c) => c.toolName),
    ["convert", "exactMath"],
  );
});
