// Packaging type check: resolves both subpaths by name to dist/*.d.ts, the
// way a TypeScript consumer on Node, Bun or Deno does, with no extra config.
import { Engine, type GenerateResult, type SourceDocument } from "syzygy";
import {
  createSyzygy,
  type SearchCorpusOutput,
  type SyzygyProvider,
  syzygyTools,
} from "syzygy/ai-sdk";

const docs: SourceDocument[] = [{ id: "a.md", text: "The tide comes in." }];
const engine = Engine.fromDocuments(docs);
const result: GenerateResult = engine.generate("The tide");
const provider: SyzygyProvider = createSyzygy({ engine });
const output: SearchCorpusOutput | undefined = undefined;
const tools = syzygyTools(engine, { code: true });
// @ts-expect-error the types are real, not `any`
const wrong: string = result.spans.length;

export { output, provider, tools, wrong };
