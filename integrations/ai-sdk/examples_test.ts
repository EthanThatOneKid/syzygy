import { test } from "bun:test";
import type { LanguageModelV4FunctionTool } from "@ai-sdk/provider";
import { generateText, isStepCount, jsonSchema, tool } from "ai";
import { Engine } from "../../mod.ts";
import { assertEquals } from "../../tests/assert.ts";
import { ExampleIndex, parseExample } from "./examples.ts";
import { createSyzygy } from "./provider.ts";
import {
  DEFAULT_ROUTE_STAGES,
  type RouteStage,
  routeToolCall,
} from "./router.ts";

const engine = Engine.fromDocuments([
  { id: "a", text: "the tide comes in over the flats" },
]);
const UNITS = ["kilometers", "miles", "meters", "feet"];

const convert: LanguageModelV4FunctionTool = {
  type: "function",
  name: "convert",
  inputSchema: {
    type: "object",
    properties: {
      amount: { type: "number" },
      from: { type: "string", enum: UNITS },
      to: { type: "string", enum: UNITS },
    },
    required: ["amount", "from", "to"],
  },
  providerOptions: {
    syzygy: {
      examples: [
        "how many {to} in {amount} {from}",
        "what is {amount} {from} in {to}",
      ],
    },
  },
};
const weather: LanguageModelV4FunctionTool = {
  type: "function",
  name: "weather",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
  providerOptions: {
    syzygy: {
      examples: ["is it raining in {city}", "what is the weather in {city}"],
    },
  },
};

test("an example is words and blanks; words are normalized", () => {
  assertEquals(parseExample("how many {to} in {amount} Metres"), [
    { literal: "how" },
    { literal: "many" },
    { blank: "to" },
    { literal: "in" },
    { blank: "amount" },
    { literal: "meter" },
  ]);
});

test("the longest shared run of words wins; blanks align with the request", () => {
  const request = "so is it raining in New York?";
  const [best] = new ExampleIndex([convert, weather]).matches(request);
  assertEquals(best.example.id, "example:weather#0");
  assertEquals(best.length, 4); // "is it raining in"
  assertEquals(request.slice(best.start, best.end), "is it raining in");
  assertEquals(request.slice(...best.regions.get("city")!), "New York?");
});

test("arguments come from under the blanks, typed and validated", () => {
  const route = (r: string) => routeToolCall(r, [convert, weather], { engine });
  const a = route("how many feet in 3 meters")!;
  assertEquals(
    [a.method, a.toolName, a.input],
    ["example", "convert", { amount: 3, from: "meters", to: "feet" }],
  );
  assertEquals(a.example?.id, "example:convert#0");
  // Order in the example decides, not cue words: "to" comes first here.
  const b = route("what is 2 miles in kilometers")!;
  assertEquals(b.input, { amount: 2, from: "miles", to: "kilometers" });
  assertEquals(route("is it raining in Oslo")!.input, { city: "Oslo" });
  // A blank whose text doesn't validate (no unit) passes the request on.
  assertEquals(route("how many apples in a basket"), null);
});

test("a request no example shares two words with goes to the next stage", () => {
  const routed = routeToolCall("weather Oslo", [weather], { engine });
  assertEquals(routed?.method ?? null, "schema");
});

test("syzygy's own search takes only covered text from under a blank", () => {
  const search: LanguageModelV4FunctionTool = {
    type: "function",
    name: "searchCorpus",
    inputSchema: {
      type: "object",
      properties: { prompt: { type: "string" } },
      required: ["prompt"],
    },
    providerOptions: { syzygy: { examples: ["tell me about {prompt}"] } },
  };
  const routed = routeToolCall(
    "tell me about how the tide comes in, thanks",
    [search],
    { engine },
  )!;
  assertEquals(routed.input, { prompt: "the tide comes in" });
});

test("route stages are modular: replace or extend the defaults", () => {
  const always: RouteStage = {
    name: "always weather",
    route: () => ({
      toolName: "weather",
      method: "schema",
      score: 0,
      input: { city: "Paris" },
      arguments: [],
    }),
  };
  const r = routeToolCall("anything", [convert, weather], {
    engine,
    routeStages: [always],
  });
  assertEquals(r?.input, { city: "Paris" });
  // Without the example stage, the example-only wording isn't understood.
  const noExamples = DEFAULT_ROUTE_STAGES.filter((s) => s.name !== "examples");
  assertEquals(
    routeToolCall("how many feet in 3 meters", [convert], {
      engine,
      routeStages: noExamples,
    })?.method,
    "schema",
  );
});

test("end to end: the call cites its example in provider metadata", async () => {
  const t = tool({
    description: "Weather.",
    inputSchema: jsonSchema<{ city: string }>(weather.inputSchema as never),
    providerOptions: weather.providerOptions,
    execute: ({ city }) => ({ text: `${city}: dry` }),
  });
  const result = await generateText({
    model: createSyzygy({ engine })(),
    tools: { weather: t },
    stopWhen: isStepCount(2),
    prompt: "is it raining in Lisbon",
  });
  assertEquals(result.steps[0].toolCalls[0].input, { city: "Lisbon" });
  const meta = result.steps[0].providerMetadata?.syzygy as {
    method: string;
    example: { id: string };
  };
  assertEquals(
    [meta.method, meta.example.id],
    ["example", "example:weather#0"],
  );
  assertEquals(result.text, "Lisbon: dry");
});
