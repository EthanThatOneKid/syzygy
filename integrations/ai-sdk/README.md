# syzygy-ai-sdk

Syzygy as [Vercel AI SDK](https://ai-sdk.dev) tools. An LLM decides when to call
them, and syzygy does work that is cited or verified. See
[issue #2](https://github.com/EthanThatOneKid/syzygy/issues/2) for the design.
The model provider comes later, in
[#4](https://github.com/EthanThatOneKid/syzygy/issues/4).

This package lives in the repo only and is not on npm. It needs `ai@^7`.

```ts
import { generateText, isStepCount } from "ai";
import { Engine } from "../../mod.ts";
import { syzygyTools } from "./mod.ts";

const { text } = await generateText({
  model: "anthropic/claude-sonnet-5.5",
  tools: syzygyTools(Engine.fromDocuments(docs)),
  stopWhen: isStepCount(5),
  prompt: "What does the lighthouse keeper write? Cite the source.",
});
```

## Tools

| Tool                 | Input                                   | Returns                                                                         |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------------------- |
| `searchCorpus`       | `prompt`, `maxTokens?`                  | text copied from the corpus with its spans, or `insufficient-coverage`          |
| `exactMath`          | `expression`                            | an exact fraction and a decimal, or an error                                    |
| `synthesizeFunction` | `examples` (`"[1,2,3] -> 14; ..."`)     | the simplest program that fits every example, or `no-fit`                       |
| `verifiedCode`       | `query`, `tests[]` (`{call, expected}`) | the first corpus function that passes every test, with its source, or `no-pass` |

- **Refusals are results.** A tool that can't answer returns
  `{ refused: true, reason }` and never throws, so the model can say the
  corpus doesn't cover something instead of guessing.
- **The model sees compact citations.** Through `toModelOutput`, the model
  gets the text plus `{ document, start, end, quote }` for each span, and
  `text.slice(start, end) === quote` always holds. Your code still gets the
  full result in `steps[].toolResults`, including per-head scores.
- **`verifiedCode` is opt-in:** `syzygyTools(engine, { code: true })`. It runs
  code from the corpus in a Bun subprocess with a stripped environment and a
  timeout. That is process isolation, not a security sandbox, so only enable
  it for corpora you trust, or pass a `codeRunner` backed by a real sandbox.
- **`searchCorpus` continues a phrase; it doesn't answer a question.** "the
  lighthouse keeper writes" works, but "what does the lighthouse keeper
  write" is refused. The tool description tells the model this.
- **You build the engine.** The package never reads files on its own.

## Development

```sh
bun install
bun test        # no API key needed; generateText runs against a mock model
bun check
AI_GATEWAY_API_KEY=... bun run example   # a real model answers from examples/notes.md
```
