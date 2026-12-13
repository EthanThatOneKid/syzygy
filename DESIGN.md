# Design notes

How Syzygy was reverse-engineered from a landing page, and where it deliberately
diverges.

## Method

Eclipse 1 (failure.fail) presents itself as a hosted product: no public
repository, license, download, or self-host option was found on the site as of
2026-12-11. So there was no code to read. The reconstruction below works from
three kinds of evidence, kept separate:

1. **Claimed** — stated on the public page.
2. **Inferred** — the standard mechanism that would produce the claimed
   behavior, mostly the published infinity-gram literature.
3. **Chosen** — Syzygy's own decisions where the page is silent or where we
   wanted different properties.

Nothing in this repository is copied from Eclipse. The example corpus is
original text written for this project.

## What the page claims

- Zero parameters, zero GPUs, zero training runs; generation from spans of a
  43.2M-token core datastore plus ten shards (library, code, wiki), roughly 11
  GB of indexed text on a plain CPU.
- The core is infinity-gram span decoding over a suffix array, steered by four
  heads: relevance, continuity, copy (from context or the live web), and
  anti-loop.
- Code answers are chosen by execution: candidates run in a sandbox and the
  first that passes its tests wins, with the source cited.
- Five lanes: exact math, program synthesis from examples, long context (up to
  160 MB per request, indexed in seconds), live web retrieval with sources in
  every reply, and library code/docs ranked and executed.
- Self-reported quality: 21/24 known-answer questions under strict grading,
  20/22 synthesis tasks on hidden tests, refusal when every candidate fails its
  check, synthesis limited to single-expression functions.

## What we inferred

- **Infinity-gram decoding.** Per Liu et al. (arXiv:2401.17377), an ∞-gram model
  takes the longest suffix of the context that occurs in the corpus, backs off
  to shorter suffixes when it does not, and estimates continuations from
  observed counts. A suffix array over token ids makes every context a
  binary-searchable range, so no n-gram table is ever materialized. This is the
  only known mechanism that makes "0 weights" literal, so Syzygy implements it
  directly.
- **Span decoding.** Emitting whole spans (rather than one token at a time)
  explains both the reported generation speed and the fluency: most of each
  sentence arrives pre-written.
- **Heads as scoring terms.** "Relevance / continuity / copy / anti-loop" reads
  as a weighted sum over candidate spans. The exact formulas are unknowable from
  outside; ours are documented in `src/engine.ts` and every result exposes the
  breakdown.
- **Lanes as routers.** Math, synthesis, and code are not language generation at
  all — they are exact solvers and verifiers that a span decoder fronts for.
  That separation is worth keeping: never ask a retrieval engine to do
  arithmetic.

## What we chose differently

- **Provenance on every span.** Eclipse cites sources for code and web answers.
  Syzygy cites _everything_: store, document, character offsets, and the exact
  quote, for every emitted span, in the library, CLI, and HTTP API alike. If a
  span cannot be traced, it is not emitted.
- **Refusal on insufficient coverage.** When no context match of at least
  `minMatch` tokens exists, generation stops and says so (CLI exit 2). A
  retrieval engine's most honest output is sometimes "not in my corpus."
- **Inspectable scoring.** Head weights are options, head scores are in the
  result object, and sampling is seeded and reproducible. There are no hidden
  logits to reverse-engineer later.
- **Open corpus, open code.** MIT-licensed engine, bring-your-own corpus, zero
  dependencies, Bun/TypeScript (v0.1 was Deno; migrated in v0.2). The datastore is yours to inspect, diff, and
  delete from — which is the actual advantage of having no weights: the model's
  knowledge is a folder of text.
- **Execution isolation, honestly labeled.** The Deno original ran
  candidates in a child process with no permissions granted. Bun has no
  runtime permission model, so the default runner is process isolation
  only: temp working directory, stripped environment, timeout. The OS
  sandbox runners ([#33](https://github.com/EthanThatOneKid/syzygy/issues/33))
  wrap that same harness, behind the same `CodeRunner` interface:
  - Linux, bubblewrap: new user, network, PID, IPC, UTS and cgroup
    namespaces. A read-only root holds only `/usr`, the system library
    directories, `/etc/ld.so.cache` and the Bun binary. `$HOME` and other
    host files are absent. The run's temp dir is the only writable path.
  - macOS, sandbox-exec: network denied, writes denied outside the temp dir.
    Reads are not confined. Apple marks sandbox-exec deprecated, though it
    still ships (checked on macOS 26).
  - Windows: no OS sandbox runner.

  Neither sandbox limits CPU or memory beyond the timeout. The default stays
  process isolation: `verifyCode` never upgrades on its own. Callers opt in
  with `selectCodeRunner()`, which reports which runner it picked, or
  `selectCodeRunner({ requireSandbox: true })`, which throws rather than fall
  back. Tests try a network call, a write outside the temp dir and a read of
  `$HOME` under the sandbox, and skip with the reason when no sandbox is
  available.

## Mechanics

### Tokenization

Words (with optional contraction) and single punctuation characters, lowercased
for matching, with character offsets preserved. Detokenization is spacing rules,
not a learned decoder. A byte-level or BPE tokenizer would raise corpus density;
word-level keeps provenance human-readable, which matters more at this scale.

### Suffix array

Prefix-doubling construction with counting sort, O(n log n). Documents are
concatenated with separator id 0, which no pattern contains, so matches cannot
cross document boundaries. Occurrence lookup is two binary searches;
longest-suffix match binary-searches the length, which is monotonic. Huge
occurrence sets are evenly sampled rather than truncated, to avoid
suffix-array-order bias.

### Saved index

A store saves to one file and loads without re-tokenizing or re-sorting
(`src/index_file.ts`). The file is a 32-byte header, a section table, and
sections that each start on an 8-byte boundary:

- **Header:** magic `SYZYGYIX`, format version, tokenizer version, a CRC-32
  of everything after the header, and the file length.
- **Token arrays:** token ids, suffix array, each token's start and end
  character offsets, each token's document, and each document's first token.
  All are raw little-endian Int32.
- **Strings:** store name, document ids and vocabulary as small JSON
  sections, and the documents' text as one UTF-8 section.

Why this shape:

- **Exact provenance.** The file holds the text the index was built from, so
  offsets never point into a file that changed on disk or was re-read with
  other line endings. Saving refuses text UTF-8 cannot round-trip (unpaired
  surrogates). Loading checks each document's length.
- **Fail loudly.** A different format or tokenizer version, a truncated file
  and a checksum mismatch each throw a clear error. A stale index would
  otherwise give wrong matches and offsets with no sign anything is wrong.
  Bump `TOKENIZER_VERSION` whenever tokenization changes.
- **Views, not parsing.** Loading wraps the token arrays in place as
  `Int32Array` views over the file's bytes. A memory-mapped reader can do the
  same with no copy, which is what
  [#27](https://github.com/EthanThatOneKid/syzygy/issues/27) needs.
- **One store per file.** A shard is a store, so a sharded corpus is a set of
  these files. Tagged sections let a later version add one, such as an
  FM-index, without moving the others.

The store itself now keeps tokens as these flat arrays rather than token
objects, so a freshly built store also uses less heap.

What #27 will still need: the CRC reads every byte, so a memory-mapped loader
should make it optional; text and vocabulary are decoded into JS strings on
load; and ids are Int32, so one shard holds under 2^31 tokens.

### Candidate generation and scoring

Candidates are gathered at the longest match and the next few backoff levels,
from every store, grouped by normalized span text with occurrence counts.
Merging backoff levels is what gives the heads a real choice: the longest match
is the most faithful continuation, shorter matches provide the stitches. Score:

```
2.2·continuity + 0.7·frequency + 1.2·relevance + 1.0·copy − 2.5·antiLoop
```

where continuity is match length over `maxMatch`, frequency is log occurrence
count normalized within the step, relevance is prompt-keyword overlap over
√span-length, copy is 1 for context-store spans, and anti-loop is the fraction
of the span's token trigrams already emitted (1 for an exact repeat). Greedy by
default; `temperature > 0` samples from a softmax over the top candidates with a
seeded PRNG.

Known weakness: greedy longest-match decoding will happily recite a document
verbatim for as long as the context keeps matching. That is faithful, and
sometimes exactly what you want (code, quotes), but beam search over spans with
a diversity term is the obvious next step for prose.

### Lanes

- **Math** — recursive-descent parser over BigInt fractions. Decimals are exact
  (`0.1 + 0.2 = 3/10`). Integer exponents only; anything that cannot be exact is
  rejected rather than approximated.
- **Synthesis** — a small program library (sums, products, extrema, filtered and
  alternating sums, …) plus affine fits `a·f(xs) + b`, simplest first, verified
  against every example. Single-expression functions over integer lists, same
  stated limit as the original.
- **Code** — fenced blocks and bare function declarations extracted from corpus
  documents, ranked by keyword overlap (camelCase-aware), then executed against caller-supplied tests in an isolated subprocess. First full pass wins; the number
  rejected first is reported.

## Security notes

- Corpus text is data, never instructions: it is tokenized and copied, not
  interpreted. The one place corpus content executes is the code lane's
  subprocess, against tests the caller wrote.
- Test expressions in the code lane are caller-supplied code and run in the
  same subprocess. With the default runner, candidate code has the invoking
  user's filesystem and network access. Do not run the code lane over
  untrusted corpora, or expose it to untrusted callers, without an OS
  sandbox runner (`selectCodeRunner({ requireSandbox: true })`) or an outer
  boundary such as a container or VM. On macOS the sandbox still lets code
  read your files; on Windows there is no sandbox runner.
- The HTTP API has no authentication. It is a local tool; put it behind
  something before exposing it.

## Evaluation plan

Self-reported numbers are how we got here, so Syzygy's should be reproducible: a
known-answer set over a fixed public corpus, a synthesis set with hidden tests,
and a coverage/refusal set (prompts the corpus cannot answer, where refusing is
the correct behavior). `bun run eval` runs these suites in CI, graded against
a committed baseline; see [Evaluation](README.md#evaluation). They are small and
written by the author, so treat a score as a regression guard, not proof of
quality.
