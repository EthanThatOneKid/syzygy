# syzygy-ai-sdk

Syzygy for the [Vercel AI SDK](https://ai-sdk.dev), in two parts:

- **A model:** syzygy itself is the model, with no LLM and no API key. With
  no tools, it continues text from the corpus. Pass any AI SDK tools, and it
  calls them through the SDK's tool loop.
- **Tools for any model:** `syzygyTools` return cited or verified results.
  Give them to an LLM, or to syzygy as the model.

Neither part needs the other.

Install syzygy from GitHub (it is not on npm) with `ai@^7`, then import
this integration from `syzygy/ai-sdk`:

```sh
bun add github:EthanThatOneKid/syzygy ai
npm install github:EthanThatOneKid/syzygy ai zod
pnpm add github:EthanThatOneKid/syzygy ai zod
deno add npm:ai npm:zod # plus the deno.json imports in Library use
```

`zod` is a peer dependency of `ai`; Bun installs it for you. The integration
runs on Node 24, Bun and Deno 2, on Windows, macOS and Linux, except
`syzygyTools` with `code: true`, which needs Bun. `createSyzygy` with
`generateText` also runs in browsers and Cloudflare Workers, bundled. See
[Library use](../../README.md#library-use) for pinning a version, the Deno
import map, and the [Runtimes](../../README.md#runtimes) table.

## At a glance

| As the model, syzygy...                  | Details                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------ |
| calls tools from requests in their words | 20/20 on the hold-out set                                                            |
| calls tools from reworded requests       | 13/24; most of the rest get no call                                                  |
| avoids wrong calls                       | 1 wrong call in 44 in-scope requests; 0 of 6 out-of-scope requests got a call        |
| calls several tools for several asks     | in parallel, or chained on an earlier result; see [Several asks](#several-asks)      |
| answers only from what it was given      | tool results, the corpus or the conversation, with a citation for every copied piece |
| costs nothing to run                     | no LLM, no API key, no network; the same request always gets the same call           |

**Use it** for structured or command-like requests, tests and offline
development. It also works as a free fallback where no call is acceptable
but a wrong one isn't.

**Don't use it** for open-ended chat. Reworded requests, questions the corpus
doesn't phrase, and anything that needs new wording are better served by an
LLM. The LLM can still call syzygy's tools; see
[Syzygy's tools, for any model](#syzygys-tools-for-any-model).

To help the router, use your users' words in tool names, descriptions and
enums. Declare abbreviations as `aliases`, and list `examples` of real
requests. You can extend routing, argument reading and answers; see below.

## Syzygy as the model

```ts
import { generateText, isStepCount } from "ai";
import { createSyzygy } from "syzygy/ai-sdk";

const syzygy = createSyzygy({ engine });

// No tools: continue the prompt from the corpus.
await generateText({ model: syzygy(), prompt: "The tide comes in over" });

// Your own tools: allow a step to call and one to answer.
await generateText({
  model: syzygy(),
  tools: { weather },
  stopWhen: isStepCount(2),
  prompt: "what's the weather in Lisbon?",
});
// → weather({ city: "Lisbon" }), then an answer copied from the tool result
```

`bun run example:model` shows it continue text from the corpus, call
`syzygyTools` and a developer's tool, and refuse. It needs no API key.

### Syzygy's tools and your tools

If you pass `syzygyTools` too, the model treats the two kinds differently.
**Syzygy's tools** come from
`syzygyTools(engine)`. **Your tools** are any other AI SDK tool, such as
`weather`. In both cases the SDK runs the tool's `execute`; syzygy only picks
the tool, fills its input and writes the answer.

| Step              | Syzygy's tools                                                                                                                                                         | Your tools                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Picking the tool  | `exactMath` and `synthesizeFunction` have built-in parsers. `searchCorpus` has built-in example phrasings ("tell me about {prompt}").                                  | Your `examples`, if you list them. Otherwise the keywords the request shares with the tool's name, description, property names and enum values.                     |
| Filling the input | The parsers write canonical input: "what is three times four" gives `{ expression: "3 * 4" }`. `searchCorpus` takes the longest part of the request the corpus covers. | Each argument is read from the request by type: enum values (with your `aliases`), numbers, booleans, lists, `pattern` matches, quoted text, or the leftover words. |
| Answering         | Built-in templates: "3 * 4 = 12", "sum(e)", the search text.                                                                                                           | Your `answer` template. Without one, syzygy picks a field: `weather` returning `{ temperatureC: 20 }` answers just "20".                                            |

- **The built-in behavior is keyed by tool name.** Keep the names `exactMath`,
  `synthesizeFunction` and `searchCorpus`. A renamed copy is routed like
  your own tools.
- **Syzygy never calls `verifiedCode`.** Its `tests` argument is a list of
  objects, which the router can't fill from a request. Use it with an LLM.
- **Math and synthesis come from `syzygyTools`.** Without them, "what is 3
  times 4" gets no call, and syzygy continues text from the corpus instead.

### Call turn

When the last message is from the user, routing runs these stages in order.
The first call wins.

1. **Parsers.** `exactMath` and `synthesizeFunction` have built-in parsers.
   Add your own with `createSyzygy({ engine, toolParsers })`. A parser turns
   a request into a tool input, or returns null. The longest parse wins. See
   [Reading arguments in words](#reading-arguments-in-words).
2. **Examples.** A tool can list example requests with blanks for its
   arguments. The example with the longest run of words in common with the
   request wins. See [Routing by example requests](#routing-by-example-requests).
3. **Schema.** Each remaining tool gets a score: the number of keywords it
   shares with the request. Keywords come from its name, description,
   property names, enum values and `inputExamples`. Required arguments fill
   by type:
   - an enum value, a number, `true`/`false`, a `[..]` list or a `pattern`
     match;
   - else a quoted string, else the leftover text.

   `searchCorpus` takes the longest span the corpus covers that contains a
   real word. In this stage, optional arguments fill only from an enum
   match. In the examples stage, an optional argument with its own blank
   fills too.

Syzygy calls the best tool whose required arguments all fill. Each
argument's `[start, end)` position in the request is in
`providerMetadata.syzygy.arguments`. If no tool fits, syzygy continues the
text from the corpus, which usually means a refusal.

Words match loosely, by a small fixed set of rules:

- **Normalization:** case, plurals (`-s`, `-es`, `-ies`) and US/UK spellings
  (`-re`/`-er`, `-ise`/`-ize`, `-our`/`-or`). "metres" matches `meters`.
- **Aliases:** `providerOptions: { syzygy: { aliases: { km: "kilometers" } } }`.
  Syzygy can't guess abbreviations, so declare them.
- **Cue words:** when several properties share an enum, a value after "to",
  "into", "in" or "as" fills the target property. A target property is
  named or described as to, target or destination. A value right after a
  number or "from" fills the source property. "how many feet are in 3
  meters" gives `from: "meters"`, `to: "feet"`.

### Several asks

A request with several asks gets one call per ask:

```ts
await generateText({
  model: syzygy(),
  tools: { ...syzygyTools(engine), convertUnits },
  stopWhen: isStepCount(4),
  prompt: "convert 10 km to miles and what is 2/3 + 5/7",
});
// step 1 → convertUnits({ amount: 10, ... }) and exactMath({ expression: "2/3 + 5/7" })
// step 2 → both answers, one line each, each cited
```

- **Splitting:** syzygy splits at `;`, `?` or `!` between sentences, "and",
  "and also", "and then" and "then". Each part is routed on its own, with
  the same stages.
- **Every part must route,** or wait on the part before it (see Chained
  calls). Otherwise syzygy makes one call for the whole request, as before.
  "convert 10 km to miles and tell me a joke" gets one call.
- **No split inside an ask.** If the whole request's call has an argument
  across a separator, syzygy doesn't split there. "add 2 and 3" and
  "[2,2] -> 4; [3,5] -> 15" stay one call each.
- **Corpus coverage isn't enough.** A part whose only match is two words the
  corpus holds doesn't count as routed.
- **Parallel:** all parts' calls go out in one step, and the SDK runs them
  together. `providerMetadata.syzygy.calls` has each call's arguments, with
  positions in the whole request, and the `part` it came from. The
  top-level `method`, `score` and `arguments` are the first call's.

**Chained calls.** A later part can use an earlier part's result:

```ts
await generateText({
  model: syzygy(),
  tools: { ...syzygyTools(engine), convertUnits },
  stopWhen: isStepCount(4),
  prompt: "what is 2/3 + 5/7, then convert it from km to miles",
});
// step 1 → exactMath({ expression: "2/3 + 5/7" })
// step 2 → convertUnits({ amount: 1.380952380952381, from: "kilometers", to: "miles" })
//          (the decimal, since 29/21 isn't a number argument)
// step 3 → "2/3 + 5/7 = 29/21" and the conversion, one line each
```

- **A part waits** when it doesn't route alone, comes after another part,
  and has exactly one of "it", "that", "this", "the result" or "the
  answer". It refers to the part just before it.
- **The value:** after that part's result comes back, syzygy puts a value
  from the result in place of the reference and routes the part again. The
  value is the field the tool declares as `result` in
  `providerOptions.syzygy` (a path, or a list tried in order), else the
  result itself if it is a scalar, else its only scalar field.
  `exactMath` tries `exact`, then `decimal`. Anything else is ambiguous,
  and the part gets no call.
- **The checks:** the call is kept only if one argument holds the copied
  value whole and another uses the request's own words. "what is 2/3 + 5/7
  and is that more than 1" gets no second call: it would only repeat the
  value. A failed or refused result is never copied.
- **Provenance:** the argument's `[start, end)` is the reference ("it"), and
  its `from` names the document (`tool:<name>`) and the value's position in
  it. The step's `providerMetadata.syzygy.documents` holds that document.
- **Steps:** each link in a chain takes a step, so set `stopWhen` to the
  number of links plus two. Syzygy stops at a step it can't route, and
  answers from what it has.

The model keeps no state between steps. It plans the request again at each
step and checks the earlier calls against the plan. If they don't match,
such as calls another model made, it answers from the results as before.

`toolChoice: "none"` skips tools. With `"required"` or a specific tool,
syzygy refuses when nothing fits, and `generateText` throws
`ToolChoiceViolationError`.

### Answer turn and text

When tool results follow the request, syzygy copies the answer from them;
see [Answers from tool results](#answers-from-tool-results). With several
results, each is answered on its own line, in request order. A part's answer
reads only that part of the request, so "relevant fields" match its own
words. If a part still waits on a result, syzygy makes that call first.

All text is copied from the corpus, the system prompt, earlier messages or
tool results. Earlier messages are cited by role and position in the
prompt: `context:system`, `context:user-1`, `context:assistant-2` and so
on. Without a system prompt, the first user message is `context:user-0`. Each text part has native `citations`:

- `startIndex`/`endIndex` locate the span in the output.
- `citedText`, with the source's start and end offsets, reproduces the exact
  quote. It can differ from the output in whitespace where the source breaks
  a line.

Full spans with head scores are in `providerMetadata.syzygy.spans`.

| What syzygy did                                                           | finish reason |
| ------------------------------------------------------------------------- | ------------- |
| wrote text until the token limit (`max-tokens`, `sentence-complete`)      | `length`      |
| wrote text until the corpus stopped covering it (`insufficient-coverage`) | `stop`        |
| answered from tool results                                                | `stop`        |
| called a tool                                                             | `tool-calls`  |
| refused with no text (`insufficient-coverage`, `no-tool-fits`)            | `other`       |

The raw value keeps syzygy's own reason.

Streaming sends one text delta per span, and a tool call as one input delta.
These return `unsupported` warnings: `stopSequences`, `topP`, `topK`, the
penalties, JSON `responseFormat`, provider-defined tools and file parts.

### How well it calls tools

`bun run eval` sends two sets of 50 single-ask requests from
[`experiments/tool-router`](../../experiments/tool-router) through
`generateText`. The tools are `syzygyTools` plus `convertUnits`, an ordinary
tool with an enum of unit names. `convertUnits` runs in three setups: schema
only, with unit abbreviations as aliases, and with aliases plus example
requests.

- **original:** the first set. Early routing work was tuned on it, so it
  flatters the router.
- **holdout:** the closer to a real score. Nobody tuned against it, with two
  exceptions. One bug fix in the words-to-symbols rules came from its
  misses. The search phrasings were written after its misses had been seen.

The eval fails when scores drop. It exits 1 if any set and setup has fewer
right calls, or more wrong or out-of-scope calls, than
[`eval-baseline.json`](eval-baseline.json). CI runs it. If a drop is an
intended trade-off, run `bun run eval --update` and commit the new baseline.

The first two columns count requests with the right tool and arguments. A
wrong call has the wrong tool or wrong arguments.

| holdout                           | Exact wording | Reworded | Wrong calls | Out of scope, no call |
| --------------------------------- | ------------- | -------- | ----------- | --------------------- |
| v0.3.0                            | 18/20         | 1/24     | 6/44        | 6/6                   |
| + loose matching, aliases         | 19/20         | 6/24     | 4/44        | 6/6                   |
| + numbers and operators in words  | 19/20         | 11/24    | 1/44        | 6/6                   |
| + search phrasings                | 20/20         | 13/24    | 1/44        | 6/6                   |
| + search phrasings, unit examples | 20/20         | 13/24    | 1/44        | 6/6                   |

- The search phrasings are built into `searchCorpus`, so every setup gets
  them. Read their hold-out gain as optimistic.
- The unit examples add nothing over aliases on either set.
- On the original set, with aliases: 20/20 exact, 16/24 reworded, 1 wrong
  call, 6/6 out of scope with no call. The words-in-numbers rules were
  chosen from this set's failures, so their jump there (6 to 16) overstates
  the gain.

**Several asks.** The `multi` set has 24 requests from
[`multi.ts`](../../experiments/tool-router/multi.ts): independent asks,
chained asks, single asks with "and" or ";" in them that must not be split,
and out-of-scope requests. It was written with the feature, so it checks the
feature works; it isn't a hold-out score. "Right" means every expected call
in order and no other. Each request runs the whole tool loop.

| multi                       | Parallel | Chained | Must not split | Out of scope, no call |
| --------------------------- | -------- | ------- | -------------- | --------------------- |
| schema only                 | 6/10     | 1/5     | 5/6            | 2/3                   |
| schema + aliases            | 10/10    | 5/5     | 6/6            | 2/3                   |
| schema + aliases + examples | 10/10    | 5/5     | 6/6            | 2/3                   |

- Without aliases, "km" is not a unit, so parts with it don't route and the
  request falls back to one call. One of those is wrong: "convert 5 miles to
  km and then convert the result from km to meters" calls
  `convertUnits({ amount: 5, from: "miles", to: "meters" })`.
- The out-of-scope miss is a single call, not a split: "tell me a joke and
  then sing a song" searches the corpus for "and then".
- The original and hold-out numbers above didn't change. A single-ask
  request that gets more than one call now counts as a wrong call; none did.

Still missed:

- **Wording outside the closed vocabulary:** "add X to Y", "take X away from
  Y", "a third of X", and function examples in prose ("[2,2] should become
  4"). The partial-parse guard makes these no call, not a wrong call.
- **Search questions that match no example**, such as "is there anything
  about seeds in my notes". A short match can also pick the wrong words:
  "what do the fishermen do in the morning?" matches "what do" and searches
  "in the morning".
- **Units with no digit** ("put a foot into centimetres").

[#14](https://github.com/EthanThatOneKid/syzygy/issues/14) tracks planned
improvements.

### Routing by example requests

A tool can list requests it answers, with a blank for each argument:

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

- **One store:** all tools' examples go into one syzygy store. Words are
  normalized as above. Each blank is a placeholder token, so no match runs
  across a blank.
- **Longest match wins:** the example with the longest run of words in
  common with the request wins, if the run is at least 2 words. The call
  cites the example in `providerMetadata.syzygy.example`: its id
  (`example:<tool>#<index>`), its text and the matched span of the request.
- **Arguments come from under the blanks:** the example's words are lined
  up with the request in order. A blank covers the request text between the
  matched words around it. Its argument is read only from there, typed and
  validated as usual. If a required argument doesn't fill, the next example
  is tried, then the schema stage.
- **A blank at the start or end** of an example covers the rest of the
  request. "is it raining in {city}" reads "Lisbon today" from "is it
  raining in Lisbon today?".
- **`examples` are not `inputExamples`:** `examples` describe requests, and
  `inputExamples` describe inputs.
- **`searchCorpus` has built-in phrasings** ("tell me about {prompt}", "look
  up {prompt}", ...). Its blank still takes only text the corpus covers.

Routing is a chain of stages. `DEFAULT_ROUTE_STAGES` is `parserStage`,
`exampleStage`, `schemaStage`. To change it, pass your own list:
`createSyzygy({ engine, routeStages: [...] })`. A stage gets the request,
the tools and the route options, and returns a call or null.

### Reading arguments in words

The built-in parsers are _readers_ (`rewrite.ts`). You can build your own:

- `lex` splits the request into pieces, each with its position.
- A **rule set** rewrites runs of pieces into canonical text. The new piece
  spans the words it replaced, so positions still point at the request.
- A **reader** has rule sets, an `accept` check on the canonical text, and
  an optional `guard`. The guard rejects a span whose neighbors show it is
  only part of what was meant. `read` returns the longest accepted span.

Syzygy's rule sets (`rules.ts`) have a closed vocabulary:

- **Numbers:** number words up to the thousands.
- **Fractions:** half, third, quarter, fifth to tenth.
- **Operators:** plus, minus, times, "multiplied by", "divided by", over.
- **Arithmetic forms:** "add X and Y", "subtract X from Y", "multiply X by
  Y", "divide X by Y", "half of X".
- **Function examples:** `[..] => n`, `[..] gives n`, `[..] into n` and
  `f([..]) = n`.

`exactMath`'s reader uses `partialParseGuard()`, so "add 2/9 to 5/9" gets no
call, not a call with just "2/9".

A new purpose is a rule set plus a reader:

```ts
import {
  createSyzygy,
  NUMBER_WORDS,
  pattern,
  readerParser,
} from "syzygy/ai-sdk";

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

An answer is a list of parts. Each part is copied from a document and cited
by position:

| Document id       | What it holds                                         |
| ----------------- | ----------------------------------------------------- |
| `tool:<name>`     | the result as canonical JSON (keys sorted, no spaces) |
| `input:<name>`    | the call's input, as canonical JSON                   |
| `template:<name>` | the tool's answer template, for its fixed words       |

A template's own text, ": " included, is cited as `template:<name>`. Only
formatting a strategy adds, such as ": " in `key: value` lines and line
breaks, has no citation. The documents are in `providerMetadata.syzygy.documents`, so you
can check every citation against its source. A repeated tool's documents
get `#2`, `#3` and so on.

**Templates:**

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

- A placeholder is a dotted path into the result (`{forecast.0.high}`), or
  `{input.<path>}` into the call's input. If a placeholder has no value,
  syzygy drops the template and the next strategy answers.
- Templates come from, in priority order: the tool's `providerOptions`,
  `createSyzygy({ answerTemplates: { toolName: "..." } })`, then the
  built-ins. The built-ins are `exactMath` ("{expression} = {exact}"),
  `synthesizeFunction` ("{program}"), `searchCorpus` ("{text}") and
  `verifiedCode` ("{code}").

**Strategies:** a chain, where the first strategy that answers wins.
`DEFAULT_ANSWER_STRATEGIES` is:

1. `failureAnswer`: a refusal or an error, answered as itself, never
   templated.
2. `templateAnswer`.
3. `textFieldAnswer`: the result's `text` field.
4. `relevantFieldsAnswer`: fields whose names share words with the request.
   "what's the temperature?" gives the `temperature` value.
5. `firstScalarAnswer`.
6. `keyValueAnswer`: `key: value` lines.

Text results, errors and denials are copied whole. To change answers, put
your own strategy first:
`createSyzygy({ engine, answerStrategies: [mine, ...DEFAULT_ANSWER_STRATEGIES] })`.
A strategy gets the request, the template, and the result and input as
canonical JSON with each value's position. It returns parts or null.

## Syzygy's tools, for any model

`syzygyTools(engine)` works with any AI SDK model. With an LLM, the LLM
decides when to call each tool:

```ts
import { generateText, isStepCount } from "ai";
import { Engine } from "syzygy";
import { syzygyTools } from "syzygy/ai-sdk";

const { text } = await generateText({
  model: "anthropic/claude-sonnet-5.5",
  tools: syzygyTools(Engine.fromDocuments(docs)),
  stopWhen: isStepCount(5),
  prompt: "What does the lighthouse keeper write? Cite the source.",
});
```

| Tool                 | Input                                   | Returns                                                                          |
| -------------------- | --------------------------------------- | -------------------------------------------------------------------------------- |
| `searchCorpus`       | `prompt`, `maxTokens?`                  | text copied from the corpus with its spans, or `insufficient-coverage`           |
| `exactMath`          | `expression`                            | an exact fraction and a decimal, or an error                                     |
| `synthesizeFunction` | `examples` (`"[1,2,3] -> 14; ..."`)     | the simplest program that fits every example, `no-fit`, or `ambiguous` + `probe` |
| `verifiedCode`       | `query`, `tests[]` (`{call, expected}`) | the first corpus function that passes every test, with its source, or `no-pass`  |

- **Refusals are results.** A tool that can't answer never throws. It
  returns `{ refused: true, reason }`, or for `exactMath`,
  `{ error: "division by zero" }` and the like. The model can then say the
  corpus doesn't cover something instead of guessing.
- **The model sees compact citations.** Through `toModelOutput`, the model
  gets the text plus `{ store, document, start, end, quote }` for each span.
  `start` and `end` are offsets into the source document, so
  `doc.text.slice(start, end) === quote` always holds. Your code still gets the
  full result, with per-head scores, in `steps[].toolResults`.
- **`verifiedCode` is opt-in:** `syzygyTools(engine, { code: true })`. By
  default it runs corpus code in a Bun subprocess with a stripped environment
  and a timeout. That is process isolation, not a security sandbox. To
  confine it, pass `codeRunner: selectCodeRunner({ requireSandbox: true })
.runner`: bubblewrap on Linux blocks network and host files; sandbox-exec
  on macOS blocks network and writes but not reads. Windows has no sandbox
  runner, so enable it there only for corpora you trust.
- **`searchCorpus` continues a phrase; it doesn't answer a question.** "the
  lighthouse keeper writes" works; "what does the lighthouse keeper write"
  is refused. The tool description tells the model this.
- **You build the engine.** The package never reads files itself.

## Development

```sh
bun install
bun test                 # no API key needed
bun check
bun run example:model    # syzygy as the model; no API key
bun run eval             # tool calling: two sets of 50, the multi set, three setups; fails below the baseline
AI_GATEWAY_API_KEY=... bun run example   # a real LLM calls syzygy's tools
```

`example.ts` hasn't run against a real LLM yet: it needs a key and a paid
call. Its default model id is unverified. Set `SYZYGY_MODEL` to use another
model.

## Design decisions

Each feature's decisions are recorded in its issue: tools
([#2](https://github.com/EthanThatOneKid/syzygy/issues/2)), the model
([#4](https://github.com/EthanThatOneKid/syzygy/issues/4)), the hold-out set
([#7](https://github.com/EthanThatOneKid/syzygy/issues/7)), answers
([#9](https://github.com/EthanThatOneKid/syzygy/issues/9)), loose matching
([#10](https://github.com/EthanThatOneKid/syzygy/issues/10)), words to symbols
([#11](https://github.com/EthanThatOneKid/syzygy/issues/11)), example
requests ([#12](https://github.com/EthanThatOneKid/syzygy/issues/12)) and
several calls per request
([#13](https://github.com/EthanThatOneKid/syzygy/issues/13)).
