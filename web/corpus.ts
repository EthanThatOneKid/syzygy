// The example corpus, bundled into the page as text.
import type { SourceDocument } from "../src/store.ts";
import code from "../examples/corpus/code.md" with { type: "text" };
import garden from "../examples/corpus/garden.md" with { type: "text" };
import tides from "../examples/corpus/tides.md" with { type: "text" };

export const exampleCorpus: SourceDocument[] = [
  { id: "code.md", text: code },
  { id: "garden.md", text: garden },
  { id: "tides.md", text: tides },
];
