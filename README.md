# Syzygy

**A zero-weights language engine.** No neural network, no training run, no GPU.
Syzygy writes by finding real spans in a corpus you give it, steering with
explicit scoring heads, and citing the exact document and character offsets
every span came from. When the corpus does not cover a prompt, it refuses
instead of inventing text.

The name is a real word: see [The name](#the-name).

> Status: experimental, v0.3 (Bun; v0.1 was Deno). The core engine, CLI, HTTP
> API, the math, synthesis and code lanes, and the [AI SDK
> integration](integrations/ai-sdk) work and are tested locally (there is no
> CI yet). Corpus scale is "fits comfortably in memory"; see the roadmap. For
> what it is good and bad at, see [Strengths and
> limitations](#strengths-and-limitations).

## The name

**Syzygy** (/ˈsɪzɪdʒi/, "SIZ-ih-jee") is an English word, not a coinage. It
comes from Late Latin _syzygia_, from Greek _suzugia_, "a yoking together",
from _syn-_ "together" and _zygon_ "yoke". It names a pairing or alignment in
several fields:

- **Astronomy:** three celestial bodies in a straight line, such as the Sun,
  Earth and Moon at new and full moon. Eclipses happen at syzygy.
- **Poetry:** two metrical feet joined as one unit.
- **Mathematics:** a relation among the generators of a module, as in
  Hilbert's syzygy theorem.
- **Jungian psychology:** a pair of complementary opposites.

Here the three aligned bodies are **context, corpus and execution**: what
you asked, what the text actually says, and what can be verified by running
it. The astronomical sense is also a nod to [Eclipse 1](#prior-art), the
engine that inspired this one: an eclipse is a syzygy.

## Quickstart

Requires [Bun](https://bun.sh) 1.x. There are no dependencies to install.

```sh
git clone https://github.com/EthanThatOneKid/syzygy
cd syzygy

# Continue a prompt from the example corpus, with sources
bun run start --prompt "The tide comes in over" --max-tokens 40
```

```text
the dark rocks and lifts the boats in the harbor. When the tide comes in,
the marsh grass bends and the channels fill with silver water. When the
tide goes out, the marsh grass stands again

Sources:
  1. corpus:tides.md chars 105-154 (matched 5 context tokens, score 1.16)
  2. corpus:tides.md chars 155-208 (matched 16 context tokens, score 2.86)
  ...
```

Bring your own corpus and context:

```sh
bun run start --corpus ~/notes --prompt "The lighthouse keeper writes"
bun run start --prompt "The lighthouse keeper writes" \
  --context examples/notes.md
```

Caller-supplied context is indexed on the fly as its own store, and spans copied
from it are boosted and cited as `context:<file>`.

The other lanes:

```sh
# Exact rational arithmetic — never a rounded float
bun run start --math "2/3 + 5/7"
# 2/3 + 5/7 = 29/21 (1.380952380952381)

# Program synthesis from examples, verified against every one
bun run start --synth "[1,2,3] -> 14; [4,5] -> 41"
# sum(e * e)

# Code chosen by execution: candidates are retrieved from the corpus and
# run in an isolated subprocess until one passes every test
bun run code --code "palindrome" \
  --test "isPalindrome('racecar') => true" \
  --test "isPalindrome('abca') => false"
```

Or serve it:

```sh
bun run serve --corpus examples/corpus --port 8787
curl -s localhost:8787/generate \
  -d '{"prompt": "The tide comes in over", "maxTokens": 40}'
```

The response is the full result object: text, every emitted span with its source
offsets, matched context length, score, and per-head breakdown.

## How it works

```
prompt ──► tokenize ──► longest suffix match per store (suffix array)
                              │
                              ▼
                    candidate spans at several
                    backoff levels, grouped & counted
                              │
                              ▼
                    five steering heads score each span
                    continuity · frequency · relevance
                    copy · anti-loop
                              │
                              ▼
                    emit best (or sample), append to
                    context, repeat — with provenance
```

- **The corpus is the model.** Each store is one suffix array over the
  concatenated token ids of its documents. Any context, however long, is a
  contiguous range in that array, found by binary search. This is the
  infinity-gram idea: use the longest suffix of the context that actually occurs
  in the corpus, and back off only when it does not.
- **Spans, not tokens.** A candidate is the run of text that followed a matching
  context somewhere in the corpus, up to a sentence boundary. Generation
  stitches spans together; novelty comes from the stitching, fluency is borrowed
  from real text.
- **Heads, not logits.** Continuity rewards longer matches, frequency rewards
  spans the corpus reaches for often, relevance rewards overlap with the
  prompt's content words, copy rewards spans from caller-supplied context, and
  anti-loop penalizes repeating yourself. Weights are plain numbers you can
  override, and every span reports its breakdown.
- **Provenance is not optional.** Each span records its store, document, and
  character offsets, plus the exact quote. `doc.text.slice(start, end)` always
  reproduces the quote.
- **Refusal is a feature.** If no context match of at least `minMatch` tokens
  exists, generation stops with `insufficient-coverage` (CLI exit code 2) rather
  than confabulating.

### Lanes

| Lane      | What it does                                                                               |
| --------- | ------------------------------------------------------------------------------------------ |
| Library   | Span decoding over your corpus, as above.                                                  |
| Context   | Your prompt-side documents become a copy-boosted store.                                    |
| Math      | Exact BigInt rational arithmetic behind a small parser. No `eval`.                         |
| Synthesis | Enumerates candidate programs, keeps the simplest that fits every example.                 |
| Code      | Retrieves candidate implementations, runs them in an isolated subprocess, first pass wins. |

The code lane runs candidates in an isolated Bun subprocess: temp working
directory, environment stripped of inherited secrets, 10-second timeout. Bun
has no runtime permission model, so that is process isolation, not a security
sandbox — only verify corpora you trust, or inject a `CodeRunner` backed by an
OS sandbox. See DESIGN.md.

## Library use

```ts
import { Engine } from "./mod.ts";

const engine = Engine.fromDocuments([
  { id: "tides.md", text: "The tide comes in over the wet sand..." },
]);

const result = engine.generate("The tide comes in", { maxTokens: 40 });
console.log(result.text);
console.log(result.spans[0].source); // { store, document, start, end }
console.log(result.spans[0].heads); // per-head score breakdown
```

Options include `temperature` (0 is greedy; above 0 samples from a softmax over
span scores), `seed` for reproducible sampling, `minMatch`/`maxMatch` for the
backoff window, `weights` for the heads, and `contextDocuments`.

## Vercel AI SDK

[`integrations/ai-sdk`](integrations/ai-sdk) connects syzygy to the AI SDK in two
ways:

- **As tools for an LLM:** `syzygyTools(engine)` lets a model search the
  corpus, do exact math, find a function from examples, or verify code. Each
  result comes back cited or verified.
- **As the model:** `createSyzygy({ engine })` makes syzygy itself the model,
  with no LLM and no API key. It calls the tools you pass in, its own
  included, fills their arguments from the request, and answers from their
  results with citations.

```ts
const result = await generateText({
  model: createSyzygy({ engine })(),
  tools: { ...syzygyTools(engine), weather },
  stopWhen: isStepCount(3),
  prompt: "what is 2/3 + 5/7?",
}); // → exactMath({ expression: "2/3 + 5/7" }), answer "2/3 + 5/7 = 29/21", cited
```

How well syzygy calls tools without weights, on a hold-out set of 50
requests (with unit abbreviations declared as aliases):

| Requests                      | Result                               |
| ----------------------------- | ------------------------------------ |
| worded like the tool's schema | 20/20 right tool and arguments       |
| reworded                      | 13/24 right; the rest mostly no call |
| out of scope                  | 6/6 got no call                      |
| any request                   | 1 wrong call in 44                   |

The sets are small, written by the author, and the last gains came from
phrasings added after the hold-out set was seen; see the integration's
README for the caveats. An LLM would get nearly every reworded request right.
The integration has its own dependencies; the core stays dependency-free.

## Performance

Generation runs on one CPU core with no GPU. `bun run bench [DIR]` indexes
every `.md`/`.txt` file under `DIR`. It then continues 50 prompts taken from the
corpus itself, for up to 200 tokens each. A token here is a word or a single
punctuation mark, not an LLM subword. Medians of three runs on an Intel Core
Ultra 7 256V with Bun 1.4.5:

| Corpus                |     Tokens | Index build | Greedy (temp 0) | Sampled (temp 1) |
| --------------------- | ---------: | ----------: | --------------: | ---------------: |
| `examples/corpus`     |        807 |      <0.01s |     ~298k tok/s |      ~395k tok/s |
| 300 markdown notes    |     42,870 |       0.03s |      ~54k tok/s |       ~92k tok/s |
| 3,000 markdown notes  |  1,057,389 |          1s |      ~25k tok/s |       ~55k tok/s |
| 12,890 markdown notes | 14,441,873 |         43s |      ~18k tok/s |       ~29k tok/s |

The markdown corpora are private notes and are not shipped. Point the script
at any folder of your own to reproduce the numbers. Each step emits a whole
span, about 9 tokens on average. The table was measured at v0.2.1. v0.3
builds output from source quotes; runs interleaved with v0.2.1 were within
noise of each other.

Memory: the index lives in the JS heap. Indexing 1M tokens of synthetic text
took about 1s and roughly 140 MB of heap, so plan on the order of 100+ MB per
million tokens.

Throughput falls as the corpus grows, but slowly: lookups are binary searches
over the suffix array. Before v0.2.1, every lookup copied all occurrences of a
pattern, so a common word in a large corpus cost time in proportion to the
corpus. On the 14M-token corpus that held greedy decoding to about 5.8k
tokens/s and sampling to about 11.4k. The index is still rebuilt on every run;
see the roadmap.

## Strengths and limitations

### Strengths

- **Every word is traceable.** Each span carries its store, document and
  character offsets, and `doc.text.slice(start, end)` reproduces it exactly.
  Through the AI SDK, even answers built from tool results cite the result,
  the call's input or the answer template for every piece.
- **It refuses instead of inventing.** When the corpus doesn't cover a
  prompt, generation stops with `insufficient-coverage` (CLI exit code 2).
- **Exact where it counts.** Math is exact rational arithmetic ("29/21", not
  1.38...). Synthesized programs fit every example given, and code is only
  returned after it passes every test.
- **Cheap and private.** No GPU, no API key, no network, no weights to
  download, no dependencies in the core. Tens of thousands of tokens per
  second on one CPU core (see [Performance](#performance)).
- **Deterministic and inspectable.** Greedy decoding (temperature 0) gives
  the same output every time. Every span reports its per-head scores, and the
  head weights are plain numbers you can change.
- **You control the knowledge.** Changing what it knows means changing the
  files you index: no training, no fine-tuning.

### Limitations

- **It only knows your corpus.** It can't answer what isn't written there,
  and it doesn't generalize or reason the way a neural model does. Its
  "reasoning" is retrieval, exact math, enumeration and test execution.
- **It continues text; it doesn't answer questions.** "The lighthouse keeper
  writes" works; "what does the lighthouse keeper write?" is usually refused,
  because questions rarely appear verbatim in a corpus.
- **Brittle to paraphrase.** Matching is on exact words, after light
  normalization in the AI SDK router. In tool calling, about half of reworded
  requests get no call (13/24 right on the hold-out set).
- **Fluency is borrowed.** Output is stitched from real spans, so it reads
  well within a span but can jump between topics at the seams. Stitching is
  greedy, one span at a time.
- **Copied verbatim.** Only index text you have the right to use, and mind
  the license of any corpus you ship. Provenance makes attribution possible;
  it does not grant rights.
- **English-shaped tokenizer.** Words are runs of ASCII letters and digits.
  Accented letters and non-Latin scripts are split into single characters
  ("café" is `caf` + `é`), so matching in other languages is poor.
- **In memory and rebuilt every run.** The index isn't saved; a 14M-token
  corpus takes about 43s to index at startup and lives in the heap. A
  trillion-token corpus would need an FM-index and memory-mapped shards.
- **The code lane is not a sandbox.** Candidates run in a Bun subprocess
  with a stripped environment and a 10-second timeout. Only verify corpora
  you trust, or inject a `CodeRunner` backed by an OS sandbox.
- **Narrow lanes.** Math has no variables or functions. Synthesis picks from
  a small fixed library of list-to-number programs (`sum(e)`, `max(e)`,
  `first + last`, ...), so it can't find anything outside it. The code lane
  only finds functions that already exist in the corpus.

### Good fits

- Search and quoting over your own notes or docs, with exact citations.
- A cited or verified tool for an LLM: grounded quotes, exact arithmetic,
  checked code (see [Vercel AI SDK](#vercel-ai-sdk)).
- A predictable, free fallback model for structured or command-like
  requests, where no call is acceptable but a wrong one isn't.

### Poor fits

- Open-ended chat, summaries, explanations, or anything that needs new
  wording.
- Questions whose answer isn't written in the corpus.
- Corpora that aren't English-like text, or are too large for memory.

## Prior art

Syzygy combines old ideas. In rough historical order:

- **Markov chains.** Andrey Markov introduced chains of dependent events in
  1913 by counting letter sequences in Pushkin's _Eugene Onegin_
  ([English translation, 2006](https://doi.org/10.1017/S0269889706001074)).
  Syzygy is a variable-order Markov chain over words: what comes next depends
  on the longest suffix of the context that occurs in the corpus. It departs
  from a classic chain by emitting whole spans, scoring them with explicit
  heads instead of transition probabilities, and keeping provenance.
- **n-gram text generation.** Claude Shannon generated text from letter and
  word n-gram statistics in
  [_A Mathematical Theory of Communication_](https://doi.org/10.1002/j.1538-7305.1948.tb01338.x)
  (1948), the first n-gram language model.
- **Back-off.** Slava Katz's
  [back-off](https://doi.org/10.1109/TASSP.1987.1165125) (1987) falls back to
  a shorter context when a longer one is unseen. Syzygy backs off the same
  way, from the longest matching suffix down to `minMatch`.
- **Suffix arrays.** Udi Manber and Gene Myers'
  [suffix arrays](https://doi.org/10.1137/0222058) (1990; journal version 1993) find every occurrence of a pattern by binary search. They are
  syzygy's index.
- **Retrieval and copying in language models.** Nearest-neighbor language
  models ([kNN-LM](https://arxiv.org/abs/1911.00172), Khandelwal et al., 2020)
  mix a neural model with retrieved examples, and
  [_Copy Is All You Need_](https://arxiv.org/abs/2307.06962) (Lan et al., 2023) generates by copying text segments from a corpus. Syzygy copies spans
  too, with no neural model at all.
- **Infini-gram.** Liu et al.,
  [_Infini-gram: Scaling Unbounded n-gram Language Models to a Trillion
  Tokens_](https://arxiv.org/abs/2401.17377) (2024), use suffix arrays to
  make n-grams of unbounded length practical. Syzygy's span decoding is this
  idea, applied to generation.
- **Programming by example.** The synthesis lane follows enumerative
  programming by example, as in FlashFill
  ([Gulwani, 2011](https://doi.org/10.1145/1926385.1926423)): try programs
  simplest first and keep one that fits every example.
- **Eclipse 1.** Syzygy is a clean-room, open-source take on
  [Eclipse 1](https://failure.fail/), a hosted zero-weights language engine.
  Its public page describes infinity-gram span decoding over a suffix array,
  four steering heads, and execution-verified code. Eclipse doesn't appear to
  publish its source, and nothing here is copied from it.
  [DESIGN.md](DESIGN.md) separates what its page claims, what we inferred,
  and what we chose differently. Syzygy adds provenance on every span,
  refusal on insufficient coverage, inspectable head scores, and a fifth head
  (frequency). Syzygy is not affiliated with Eclipse or failure.fail.

## Roadmap

- [ ] Sharded, memory-mapped stores; FM-index for large corpora
- [ ] Web lane: fetched pages become a temporary context store, with URLs as
      provenance
- [ ] Evaluation harness: known-answer and synthesis benchmarks with strict
      grading, run in CI
- [ ] Better stitching: beam search over spans instead of greedy choice
- [ ] Corpus tooling: build an index once, load it without re-tokenizing
- [ ] A small web UI that shows spans lighting up in their source documents

## Development

```sh
bun test          # no dependencies
bun check         # type-check
bun fmt           # format
bun run bench     # throughput on examples/corpus, or pass a folder
```

`bun test` runs the core tests only (see `bunfig.toml`). The AI SDK
integration has its own:

```sh
cd integrations/ai-sdk && bun install && bun test
```

## License

MIT. See [LICENSE](LICENSE).
