import { test } from "bun:test";
import type { JSONSchema7 } from "@ai-sdk/provider";
import { generateText, jsonSchema, tool } from "ai";
import { Engine } from "../../mod.ts";
import { assertEquals } from "../../tests/assert.ts";
import { normalizeWord, pickEnums } from "./matching.ts";
import { createSyzygy } from "./mod.ts";

test("normalization: singular and US/UK spelling, short words left alone", () => {
  const same = (a: string, b: string) =>
    assertEquals(normalizeWord(a), normalizeWord(b), `${a} vs ${b}`);
  same("kilometres", "kilometers");
  same("Metres", "meter");
  same("inches", "inch");
  same("cities", "city");
  same("colour", "color");
  same("organise", "organize");
  for (const word of [
    "is",
    "gas",
    "lbs",
    "more",
    "four",
    "rise",
    "this",
    "process",
  ]) {
    assertEquals(normalizeWord(word), word, word);
  }
});

const UNITS = ["kilometers", "miles", "meters", "feet"];
const unitProps: [string, JSONSchema7][] = [
  ["amount", { type: "number" }],
  ["from", { type: "string", enum: UNITS }],
  ["to", { type: "string", enum: UNITS }],
];
const values = (request: string, aliases = {}) =>
  Object.fromEntries(
    [...pickEnums(request, unitProps, aliases)].map(([k, v]) => [k, v.value]),
  );

test("cue words bind a shared enum by role, not by order", () => {
  assertEquals(values("how many feet are in 3 meters"), {
    from: "meters",
    to: "feet",
  });
  assertEquals(values("convert 5 miles to kilometers"), {
    from: "miles",
    to: "kilometers",
  });
  assertEquals(values("from meters, how many feet is it"), {
    from: "meters",
    to: "feet",
  });
  // No cues at all: values fill in order, as before.
  assertEquals(values("miles kilometers"), { from: "miles", to: "kilometers" });
});

test("aliases map request words to enum values; positions stay on the request", () => {
  const request = "42 km in mi";
  const picks = pickEnums(request, unitProps, {
    km: "kilometers",
    mi: "miles",
  });
  assertEquals(picks.get("from")?.value, "kilometers");
  assertEquals(picks.get("to")?.value, "miles");
  assertEquals(
    request.slice(picks.get("from")!.start, picks.get("from")!.end),
    "km",
  );
  // An alias for a value the enum doesn't have is ignored.
  assertEquals(
    values("42 km in parsecs", { parsecs: "parsecs", km: "kilometers" }),
    { from: "kilometers" },
  );
});

test("in generateText: spelling variants and aliases reach the call", async () => {
  const convert = tool({
    description: "Convert an amount between units.",
    inputSchema: jsonSchema<{ amount: number; from: string; to: string }>({
      type: "object",
      properties: {
        amount: { type: "number" },
        from: { type: "string", enum: UNITS },
        to: { type: "string", enum: UNITS },
      },
      required: ["amount", "from", "to"],
    }),
    providerOptions: { syzygy: { aliases: { km: "kilometers", ft: "feet" } } },
    execute: () => "ok",
  });
  const model = createSyzygy({
    engine: Engine.fromDocuments([{ id: "x", text: "nothing relevant here" }]),
  })();
  const call = async (prompt: string) =>
    (await generateText({ model, tools: { convert }, prompt })).steps[0]
      .toolCalls[0]?.input;
  assertEquals(await call("what's 6 feet in metres"), {
    amount: 6,
    from: "feet",
    to: "meters",
  });
  assertEquals(await call("a marathon is 42 km, how many miles is that"), {
    amount: 42,
    from: "kilometers",
    to: "miles",
  });
  assertEquals(await call("how many ft in 2 kilometres"), {
    amount: 2,
    from: "kilometers",
    to: "feet",
  });
});
