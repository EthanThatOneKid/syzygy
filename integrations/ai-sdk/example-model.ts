/**
 * Syzygy as the model: no LLM and no API key. It calls its own tools,
 * fills arguments from the request, answers from tool results, and
 * continues text from the corpus, citing everything.
 *
 *   bun run example:model
 */
import { generateText, isStepCount, jsonSchema, tool } from "ai";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine } from "../../mod.ts";
import { createSyzygy, syzygyTools } from "./mod.ts";

const corpus = "../../examples/corpus";
const engine = Engine.fromDocuments(
  await Promise.all(
    (await readdir(corpus, { withFileTypes: true }))
      .filter((e) => e.isFile())
      .map(async (e) => ({
        id: e.name,
        text: await readFile(join(corpus, e.name), "utf8"),
      })),
  ),
);
const syzygy = createSyzygy({ engine });

const weather = tool({
  description: "Get the current weather for a city.",
  inputSchema: jsonSchema<{ city: string }>({
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  }),
  // The answer template: fixed words plus fields of the result and the input.
  providerOptions: {
    syzygy: { answer: "{input.city}: {temperatureC}°C and {conditions}." },
  },
  execute: () => ({ temperatureC: 21, conditions: "sunny", humidity: 0.6 }),
});

for (const prompt of [
  "what is 2/3 + 5/7?",
  "find a function where [1,2,3] -> 14; [4,5] -> 41",
  "what's the weather in Lisbon?",
  "The tide comes in over",
  "book me a flight to Denver",
]) {
  const result = await generateText({
    model: syzygy(),
    tools: { ...syzygyTools(engine), weather },
    stopWhen: isStepCount(3),
    prompt,
  });
  console.log(`\n> ${prompt}`);
  for (const step of result.steps) {
    for (const call of step.toolCalls)
      console.log(`  → ${call.toolName}(${JSON.stringify(call.input)})`);
  }
  console.log(
    result.text
      ? `  ${result.text}`
      : `  (no answer: ${result.rawFinishReason})`,
  );
  const text = result.content.find((p) => p.type === "text") as
    | { citations?: { source: { id: string }; citedText?: string }[] }
    | undefined;
  for (const c of text?.citations ?? [])
    console.log(`    cites ${c.source.id}: "${c.citedText}"`);
}
