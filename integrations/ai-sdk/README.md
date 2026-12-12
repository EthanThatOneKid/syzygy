# syzygy-ai-sdk

Syzygy for the [Vercel AI SDK](https://ai-sdk.dev), in two parts:

- **Tools** ([#2](https://github.com/EthanThatOneKid/syzygy/issues/2)): an LLM
  decides when to call them, and syzygy does work that is cited or verified.
- **A model** ([#4](https://github.com/EthanThatOneKid/syzygy/issues/4)):
  syzygy itself is the model. It calls tools, its own included, through the
  SDK's normal tool loop, with no LLM and no API key.

This package lives in the repo only and is not on npm. It needs `ai@^7` and
`@ai-sdk/provider@^4`.

## At a glance

| As the model, syzygy...                  | Details                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| calls tools from requests in their words | 20/20 on the hold-out set                                                                           |
| calls tools from reworded requests       | 13/24; most of the rest get no call                                                                 |
| avoids wrong calls                       | 1 wrong call in 44 in-scope requests; 0 of 6 out-of-scope requests got a call                       |
| makes one call per user turn             | no multi-step plans, no parallel calls ([#13](https://github.com/EthanThatOneKid/syzygy/issues/13)) |
| answers only from what it was given      | tool results, the corpus, or the conversation, with a citation for every copied piece               |
| costs nothing to run                     | no LLM, no API key, no network; the same request always gets the same call                          |

**Use it** for structured or command-like requests, for tests and offline
development, or as a free fallback where no call is acceptable but a wrong
one isn't. **Don't use it** for open-ended chat: reworded requests, questions
the corpus doesn't phrase, and anything needing new wording are better
served by an LLM, which can call syzygy's tools instead (see [Syzygy as tools
for an LLM](#syzygy-as-tools-for-an-llm)).

You can help the router a lot: use the words your users type in tool names,
descriptions and enums, declare abbreviations as `aliases`, and list
`examples` of real requests. Routing, argument reading and answers are all
chains you can extend; see below.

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
2. **Examples.** A tool can list example requests, with blanks for its
   arguments. The example sharing the longest run of words with the request
   wins. See [Routing by example requests](#routing-by-example-requests).
3. **Schema.** Other tools are scored by the keywords they share with the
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

4. **Call** the best tool whose required arguments are all filled. Each
   argument's `[start, end)` position in the request is in
   `providerMetadata.syzygy.arguments`. If no tool fits, syzygy continues the
   text from the corpus, which usually means a refusal.

`toolChoice: "none"` skips tools. `"required"`, or a specific tool, refuses
when nothing fits, which `generateText` reports as `ToolChoiceViolationError`.

**Answer turn** (tool results follow the request): the answer is copied from
the results, as described in [Answers from tool results](#answers-from-tool-results).
That's one tool call per user turn; syzygy doesn't plan several steps.

**Text** is copied from the corpus, from the system prompt or earlier messages
(cited as `context:system`, `context:user-1`, and so on), or from tool
results. Each text part has native `citations`. `startIndex`/`endIndex` locate
the span in the output, and `citedText` with the source's start and end
offsets reproduces the exact quote. The two can differ in whitespace where the
source breaks a line. Full spans with head scores are in
`providerMetadata.syzygy.spans`.

| syzygy stop reason                      | finish reason            |
| --------------------------------------- | ------------------------ |
| `max-tokens`, `sentence-complete`       | `length`                 |
| an answer from tool results             | `stop`                   |
| `insufficient-coverage`, `no-tool-fits` | `other` (raw value kept) |
| a tool call                             | `tool-calls`             |

Streaming sends one text delta per span, and a tool call as one input delta.
`stopSequences`, `topP`, `topK`, the penalties, JSON `responseFormat`,
provider-defined tools and file parts return `unsupported` warnings.

### How well it calls tools

`bun run eval` runs two sets of 50 requests from
[`experiments/tool-router`](../../experiments/tool-router) through
`generateText`. Syzygy's own tools come from `syzygyTools`, and `convertUnits`
is an ordinary developer tool with an enum of unit names. It is scored three
ways: with the schema alone, with a standard list of unit abbreviations
declared as aliases, and with aliases plus example requests.

- **original:** the set from #3. #6 was tuned while looking at it, so it
  flatters the router.
- **holdout** (#7): the closer to a real score. It was not tuned against,
  with two exceptions: one bug in #11's scope was found through it, and the
  search phrasings in #12 were written after its misses had been seen.

| holdout                     | Exact wording | Reworded | Wrong calls | Out of scope, no call |
| --------------------------- | ------------- | -------- | ----------- | --------------------- |
| v0.3.0 (before #10)         | 18/20         | 1/24     | 6/44        | 6/6                   |
| + #10, aliases              | 19/20         | 6/24     | 4/44        | 6/6                   |
| + #11, aliases              | 19/20         | 11/24    | 1/44        | 6/6                   |
| + #12, aliases              | 20/20         | 13/24    | 1/44        | 6/6                   |
| + #12, aliases and examples | 20/20         | 13/24    | 1/44        | 6/6                   |

On the original set, with aliases: 20/20 exact, 16/24 reworded, 1 wrong
call, and 6/6 out of scope with no call. The #12 rows' gain comes from the
search phrasings built into `searchCorpus`, which every configuration uses.
The unit examples add nothing over aliases on either set. Those phrasings
were written after the hold-out set had been seen, so read #12's hold-out
gain as optimistic. #11's vocabulary was chosen from the
original set's failures, so its jump there (6 to 16) overstates the gain. The
first two columns count requests with the right tool and arguments. A wrong
call is a call with the wrong tool or wrong arguments.

What's still missed:

- **Wording outside the closed vocabulary:** "add X to Y", "take X away
  from Y", "a third of X", and function examples in prose ("[2,2] should
  become 4"). The partial-parse guard turns these into no call instead of a
  wrong one.
- **Search questions that match no example**, such as "is there anything
  about seeds in my notes". A short match can also pick the wrong words:
  "what do the fishermen do in the morning?" matches "what do" and searches
  "in the morning".
- **Units with no digit** ("put a foot into centimetres").

Planned improvements are tracked in
[#14](https://github.com/EthanThatOneKid/syzygy/issues/14).

### Routing by example requests

A tool can list requests it answers, with a blank for each argument (#12):

```ts
const convertUnits = tool({
  // ...
  providerOptions: {
    syzygy: {
      examples: [
        "how many {to} in {amount} {from}",
        "convert {amount} {from} to {to}",
      ],
      aliases: { km: "kilometers", mi: "miles" },
    },
  },
});
// "how many miles in 10 km" -> convertUnits({ amount: 10, from: "kilometers", to: "miles" })
```

- **One store for all examples.** Every tool's examples are indexed together
  in a syzygy store. The words are normalized as above, and each blank is a
  placeholder token, so no match runs across a blank.
- **Longest match wins.** The example sharing the longest run of words with
  the request (at least 2) wins. The call cites it in
  `providerMetadata.syzygy.example`, with its id (`example:<tool>#<index>`),
  its text, and the matched span of the request.
- **Arguments come from under the blanks.** The example's words are lined up
  with the request in order. Each blank covers the request text between the
  matched words around it, and its argument is found only there, typed and
  validated as usual. If a required argument doesn't fill, the next example
  is tried, then the schema stage.
- **A blank at the start or end** of an example covers the rest of the
  request: "is it raining in {city}" reads "Lisbon today" from "is it raining
  in Lisbon today?".
- **Separate from `inputExamples`:** `examples` describe requests;
  `inputExamples` describe inputs. Syzygy's own `searchCorpus` comes with a
  few search phrasings ("tell me about {prompt}", "look up {prompt}", ...);
  its blank still takes only text the corpus covers.

**Routing is a chain of stages:** `DEFAULT_ROUTE_STAGES` is `parserStage`,
`exampleStage`, `schemaStage`, and the first call wins. To change routing,
pass your own list with `createSyzygy({ engine, routeStages: [...] })`. A
stage gets the request, the tools and the route options, and returns a call
or null.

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

### Answers from tool results

An answer is built from parts, and each part is copied from a document and
cited by position (#9):

| Document id       | What it holds                                         |
| ----------------- | ----------------------------------------------------- |
| `tool:<name>`     | the result as canonical JSON (keys sorted, no spaces) |
| `input:<name>`    | the call's input, as canonical JSON                   |
| `template:<name>` | the tool's answer template, for its fixed words       |

Only formatting between copied parts, such as ": " and line breaks, is
uncited. The documents are in `providerMetadata.syzygy.documents`, so every
citation can be checked against its source. A repeated tool's documents get
`#2`, `#3` and so on.

**Templates.** Give a tool an answer template:

```ts
const weather = tool({
  // ...
  providerOptions: {
    syzygy: { answer: "{input.city}: {temperatureC}°C and {conditions}." },
  },
  execute: async ({ city }) => ({ temperatureC: 21, conditions: "sunny" }),
});
// "what's the weather in Lisbon?" -> "Lisbon: 21°C and sunny."
```

- **Placeholders:** a placeholder is a dotted path into the result
  (`{forecast.0.high}`), or `{input.<path>}` into the call's input. If any
  placeholder has no value, the template is dropped and the next strategy
  answers.
- **Where templates come from,** in priority order: the tool's
  `providerOptions`, then `createSyzygy({ answerTemplates: { toolName: "..." } })`,
  then the built-ins for syzygy's own tools. The built-ins are `exactMath`
  ("{expression} = {exact}"), `synthesizeFunction` ("{program}"),
  `searchCorpus` ("{text}") and `verifiedCode` ("{code}").

**Strategies.** Answers come from a chain of strategies; the first that
answers wins. `DEFAULT_ANSWER_STRATEGIES` is:

1. `failureAnswer`: a refusal or an error is answered as itself, never
   templated.
2. `templateAnswer`.
3. `textFieldAnswer`: the result's `text` field.
4. `relevantFieldsAnswer`: fields whose names share words with the request.
   "what's the temperature?" gives the `temperature` value.
5. `firstScalarAnswer`.
6. `keyValueAnswer`: `key: value` lines.

Text results, errors and denials are copied whole. To change how answers
are made, put your own strategy in front:
`createSyzygy({ engine, answerStrategies: [mine, ...DEFAULT_ANSWER_STRATEGIES] })`.
A strategy gets the request, the result and input as canonical JSON with the
position of every value, and the template. It returns parts or null.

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
bun run eval             # tool calling: two sets of 50 requests, three setups
AI_GATEWAY_API_KEY=... bun run example   # a real LLM calls syzygy's tools
```

`example.ts` hasn't been run against a real LLM yet (it needs a key and a paid
call), and its default model id is unverified; pass any AI SDK model.
