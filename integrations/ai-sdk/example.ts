/**
 * An LLM answers a question about examples/notes.md using syzygy's tools,
 * and cites its sources.
 *
 *   AI_GATEWAY_API_KEY=... bun run example
 *
 * Uses the Vercel AI Gateway. Set SYZYGY_MODEL to pick another model.
 */
import { generateText, isStepCount } from "ai";
import { readFile } from "node:fs/promises";
import { Engine } from "../../mod.ts";
import { syzygyTools } from "./mod.ts";

const notes = await readFile("../../examples/notes.md", "utf8");
const engine = Engine.fromDocuments([{ id: "notes.md", text: notes }]);

const result = await generateText({
  model: process.env.SYZYGY_MODEL ?? "anthropic/claude-sonnet-5.5",
  tools: syzygyTools(engine),
  stopWhen: isStepCount(5),
  system:
    "Answer only from tool results. Cite each claim as (notes.md chars START-END). " +
    "If the tools refuse, say the notes don't cover it.",
  prompt: "What does the lighthouse keeper write, and when?",
});

for (const step of result.steps) {
  for (const call of step.toolCalls)
    console.log(`→ ${call.toolName}(${JSON.stringify(call.input)})`);
}
console.log(`\n${result.text}`);
