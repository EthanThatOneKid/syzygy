# syzygy-ai-sdk

Syzygy for the [Vercel AI SDK](https://ai-sdk.dev), in two parts:

- **Tools** ([#2](https://github.com/EthanThatOneKid/syzygy/issues/2)): an LLM
  decides when to call them, and syzygy does work that is cited or verified.
- **A model** ([#4](https://github.com/EthanThatOneKid/syzygy/issues/4)):
  syzygy itself is the model. It calls tools, its own included, through the
  SDK's normal tool loop, with no LLM and no API key.

This package lives in the repo only and is not on npm. It needs `ai@^7` and
`@ai-sdk/provider@^4`.

## Syzygy as the model

```ts
import { generateText, isStepCount } from "ai";
import { createSyzygy, syzygyTools } from "./mod.ts";

const syzygy = createSyzygy({ engine });
const result = await generateText({
  model: syzygy(),
  tools: { ...syzygyTools(engine), weather },
  stopWhen: isStepCount(3),
  prompt: "what's the weather in Lisbon?",
});
// → weather({ city: "Lisbon" }), then an answer copied from the tool result
```

Run `bun run example:model` to see it call its own tools and a developer's
tool, continue text from the corpus, and refuse. No API key is needed.

**Call turn** (the last message is from the user):

1. **Parsers.** Syzygy's own `exactMath` and `synthesizeFunction` have built-in
   parsers. Pass your own with `createSyzygy({ engine, toolParsers })`: each
   one turns a request into a tool input, or returns null. The longest parse
   wins. See [Reading arguments in words](#reading-arguments-in-words).
2. **Schema.** Other tools are scored by the keywords they share with the
   request: name, description, property names, enum values and
   `inputExamples`. Required arguments are then filled by type, from an enum
   value in the request, a number, `true`/`false`, a `[..]` list, a
   `pattern` match, a quoted string, or the leftover text. Syzygy's own
   `searchCorpus` takes the longest span the corpus covers that contains a
   real word. Optional arguments are filled only from an enum match.

   Words match loosely, by a small fixed set of rules (#10):
   - **Normalization:** case, plurals (`-s`, `-es`, `-ies`) and US/UK
     spellings (`-re`/`-er`, `-ise`/`-ize`, `-our`/`-or`). So "metres"
     matches `meters`.
   - **Aliases a tool declares:**
     `providerOptions: { syzygy: { aliases: { km: "kilometers" } } }`.
     Abbreviations can't be guessed, so declare them.
   - **Cue words:** when several properties share an enum, a value after
     "to", "into", "in" or "as" fills the target-like property (named or
     described as to, target or destination), and a value right after a
     number or "from" fills the source-like one. So "how many feet are in 3
     meters" gives `from: "meters"`, `to: "feet"`.

3. **Call** the best tool whose required arguments are all filled. Each
   argument's `[start, end)` position in the request is in
   `providerMetadata.syzygy.arguments`. If no tool fits, syzygy continues the
   text from the corpus, which usually means a refusal.

`toolChoice: "none"` skips tools. `"required"`, or a specific tool, refuses
when nothing fits, which `generateText` reports as `ToolChoiceViolationError`.

**Answer turn** (tool results follow the request): the answer is copied from
the results, rendered as text, and cited as `tool:<name>`. That's one tool call
per user turn; syzygy doesn't plan several steps.

**Text** is copied from the corpus, from the system prompt or earlier messages
(cited as `context:system`, `context:user-1`, and so on), or from tool
results. Each text part has native `citations`. `startIndex`/`endIndex` locate
the span in the output, and `citedText` with the source's start and end
offsets reproduces the exact quote. The two can differ in whitespace where the
source breaks a line. Full spans with head scores are in
`providerMetadata.syzygy.spans`.

| syzygy stop reason                      | finish reason            |
| --------------------------------------- | ------------------------ |
| `sentence-complete`                     | `stop`                   |
| `max-tokens`                            | `length`                 |
| `insufficient-coverage`, `no-tool-fits` | `other` (raw value kept) |
| a tool call                             | `tool-calls`             |

Streaming sends one text delta per span, and a tool call as one input delta.
`stopSequences`, `topP`, `topK`, the penalties, JSON `responseFormat`,
provider-defined tools and file parts return `unsupported` warnings.

### How well it calls tools

`bun run eval` runs two sets of 50 requests from
[`experiments/tool-router`](../../experiments/tool-router) through
`generateText`. Syzygy's own tools come from `syzygyTools`, and `convertUnits`
is an ordinary developer tool with an enum of unit names. It is scored twice:
with the schema alone, and with a standard list of unit abbreviations
declared as aliases.

- **original:** the set from #3. #6 was tuned while looking at it, so it
  flatters the router.
- **holdout** (#7): never tuned against. Treat this one as the real score.

| holdout             | Exact wording | Reworded | Wrong calls | Out of scope, no call |
| ------------------- | ------------- | -------- | ----------- | --------------------- |
| v0.3.0 (before #10) | 18/20         | 1/24     | 6/44        | 6/6                   |
| + #10, aliases      | 19/20         | 6/24     | 4/44        | 6/6                   |
| + #11, schema only  | 19/20         | 7/24     | 1/44        | 6/6                   |
| + #11, aliases      | 19/20         | 11/24    | 1/44        | 6/6                   |

On the original set, with aliases: 19/20 exact, 16/24 reworded, 1 wrong
call, and 6/6 out of scope with no call. #11's vocabulary was chosen from the
original set's failures, so its jump there (6 to 16) overstates the gain. The
first two columns count requests with the right tool and arguments. A wrong
call is a call with the wrong tool or wrong arguments.

What's still missed:

- **Wording outside the closed vocabulary:** "add X to Y", "take X away
  from Y", "a third of X", and function examples in prose ("[2,2] should
  become 4"). The partial-parse guard turns these into no call instead of a
  wrong one.
- **Search requests phrased as questions** that share no words with the
  search tool. #12 targets these.
- **Units with no digit** ("put a foot into centimetres").

Planned improvements are tracked in
[#14](https://github.com/EthanThatOneKid/syzygy/issues/14).

### Reading arguments in words

The built-in parsers are _readers_ (`rewrite.ts`), and you can build your own
for your own tool:

- `lex` splits the request into pieces, each with its position.
- A **rule set** rewrites runs of pieces into canonical text, grouped by
  purpose. The new piece spans the words it replaced, so positions still
  point at the original request.
- A **reader** is a purpose: rule sets, an `accept` check on the canonical
  text, and an optional `guard` that rejects a span whose neighbors show it's
  only part of what was meant. `read` returns the longest accepted span.

Syzygy's rule sets (`rules.ts`, #11) have a closed vocabulary:

- **Numbers:** number words up to the thousands.
- **Fractions:** half, third, quarter, fifth to tenth.
- **Operators:** plus, minus, times, "multiplied by", "divided by", over.
- **Arithmetic forms:** "add X and Y", "subtract X from Y", "multiply X by Y",
  "divide X by Y", "half of X".
- **Function examples:** `[..] => n`, `[..] gives n`, `[..] into n` and
  `f([..]) = n`.

`exactMath`'s reader uses `partialParseGuard()`. "add 2/9 to 5/9" gets no
call, rather than a call with just "2/9".

A new purpose is a rule set plus a reader:

```ts
import {
  createSyzygy,
  NUMBER_WORDS,
  pattern,
  readerParser,
} from "syzygy-ai-sdk";

const percent = readerParser("percent", {
  purpose: "a percentage",
  ruleSets: [
    NUMBER_WORDS,
    {
      purpose: "percent",
      rules: [
        pattern(
          "n percent",
          [(p) => /^\d+$/.test(p.text), "percent"],
          ([n]) => `${n}%`,
        ),
      ],
    },
  ],
  accept: (text) => (/^\d+%$/.test(text) ? text : null),
});
const syzygy = createSyzygy({ engine, toolParsers: { setVolume: percent } });
// "set the volume to sixty percent" -> setVolume({ percent: "60%" }), citing "sixty percent".
```

## Syzygy as tools for an LLM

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
  gets the text plus `{ store, document, start, end, quote }` for each span, and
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
bun test                 # no API key needed
bun check
bun run example:model    # syzygy as the model; no API key
bun run eval             # the 50-request tool-calling test
AI_GATEWAY_API_KEY=... bun run example   # a real LLM calls syzygy's tools
```
