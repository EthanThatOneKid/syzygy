# Experiment: tool calling with zero weights

Can syzygy choose a tool and fill in its arguments without a trained model?
This prototype tries, and scores itself on 50 requests. See
[issue #2](https://github.com/EthanThatOneKid/syzygy/issues/2) for the AI SDK
proposal this feeds into.

```sh
bun run experiments/tool-router/run.ts            # scores and failures
bun run experiments/tool-router/run.ts --verbose  # every request and answer
```

## How the router works

[`router.ts`](router.ts) has four tools: `exactMath` and `synthesizeFunction`,
which have parsers, and `convertUnits` and `searchCorpus`, which don't.

1. **Try each parser.** Every span of the request is run through each
   parser. The longest span that parses becomes the argument, and its tool
   wins.
2. **Else match examples.** A tool without a parser is considered only if the
   request shares a keyword with its description or examples. Its blanks are
   filled from an example template (`convert {amount} {from} to {to}`), or
   failing that by type: a number, a known unit, or a span the corpus covers.
3. **Else refuse.**

Every argument records its `[start, end)` characters in the request. After the
call, the tool's result is added as a context document `tool:<name>`, and the
answer is generated from it, so each answer span cites the tool call.

Variant B also treats corpus coverage as `searchCorpus`'s parser: if three or
more consecutive request tokens appear in the corpus, search wins.

## Test set

[`cases.ts`](cases.ts) was written and committed before the router. It has 11
requests per tool: 5 in the wording or notation of the tool's examples, and 6
reworded. Six more should be refused, and some of those share words with a
tool on purpose ("convert my resume to a PDF", "weather in the harbor").

## Results

Variant A, the router as designed:

|                          | Exact wording | Reworded    | All in scope |
| ------------------------ | ------------- | ----------- | ------------ |
| Right tool               | 20/20 (100%)  | 5/24 (21%)  | 25/44 (57%)  |
| Right tool and arguments | 20/20 (100%)  | 2/24 (8%)   | 22/44 (50%)  |
| Refused (wrongly)        | 0/20 (0%)     | 19/24 (79%) | 19/44 (43%)  |

- Out-of-scope requests refused: 6/6.
- Argument offsets that reproduce the text: 25/25.
- Answers that cite only the tool result: 25/25.

Variant B, with coverage as the search parser:

|                          | Exact wording | Reworded    | All in scope |
| ------------------------ | ------------- | ----------- | ------------ |
| Right tool               | 19/20 (95%)   | 7/24 (29%)  | 26/44 (59%)  |
| Right tool and arguments | 19/20 (95%)   | 3/24 (13%)  | 22/44 (50%)  |
| Refused (wrongly)        | 1/20 (5%)     | 17/24 (71%) | 18/44 (41%)  |

- Out-of-scope requests refused: 5/6. "What's the weather in the harbor
  tomorrow" went to search because "in the harbor" is in the corpus.

## What failed, and why

Almost every failure is a reworded request. Variant A never picked a wrong
tool: it either got the tool right or refused.

- **Math in words** ("two thirds plus five sevenths", "multiply 6 by 7"): the
  parser takes symbols only, so the request is refused.
- **Math partly in words** ("add 3/4 and 1/8", "subtract 1/6 from 1/2"): the
  right tool is chosen, but only one fraction parses, so the argument is
  wrong. This is worse than refusing, because the answer is confidently
  wrong.
- **Other example notations** (`=>`, "into", "gives", `f([2,3]) = 5`): the
  synthesis parser takes only `[..] -> n`, so all six are refused.
- **Spelling variants** ("kilometres", "metres", "kilos") and **no digit**
  ("a mile"): not in the unit list, so refused. Two reworded conversions
  passed because filling arguments by type doesn't care about word order.
- **Search without a trigger word**: five of six reworded searches share no
  keyword with the search tool's examples, so they never reach it. Variant B
  catches some of these, but it also accepts an out-of-scope request, and it
  chooses a short covered span ("in the evening") instead of the topic
  ("lighthouse keeper").

## Two fixes made after the first run

- The coverage path didn't set the argument's value, so Variant B scored
  correct searches as wrong arguments. This was a scoring bug in the router.
- Answers ran past the end of the tool result and stitched in unrelated corpus
  code (5 synthesis answers). The answer is now capped at the result's length,
  which took answers citing only the tool from 20/25 to 25/25.

## Verdict

- **Worth building:** parser-first routing for tools whose input has a
  notation (math, examples, units, dates, URLs, IDs). It was exact on exact
  wording, never picked the wrong tool, recorded positions for every argument,
  and refused everything out of scope. Feeding results back as `tool:<name>`
  sources gives every answer a citation.
- **Not worth building:** a general natural-language router. Getting reworded
  requests right needs number words, operator words, spelling variants and
  phrase lists, and each one is a hand-written list that never ends. That is
  the job an LLM does, so the AI SDK tools design in issue #2 stands: let the
  LLM route, and let syzygy verify and cite.
- **One cheap improvement if this ships:** reject a parse that leaves
  arithmetic words ("add", "and", "from", "half") next to it. That would turn
  the three confidently wrong math answers into refusals.

Also seen: `detokenize` puts spaces inside numbers ("29 / 21", "8. 04672").
That is an existing tokenizer bug, not part of this experiment.
