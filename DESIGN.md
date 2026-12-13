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

- **Web: given URLs, no search.** Eclipse claims live web retrieval. Syzygy
  fetches only URLs the caller names, because a search engine would be a
  dependency and a ranking it cannot cite. Fetched pages become a temporary
  "web" store with the same provenance as any other: the document id is the
  page's final URL, and offsets point into the extracted text the caller
  gets back.

## Mechanics

### Tokenization

Words (with optional contraction) and single punctuation characters, lowercased
for matching, with character offsets preserved. Detokenization is spacing rules,
not a learned decoder. A byte-level or BPE tokenizer would raise corpus density;
word-level keeps provenance human-readable, which matters more at this scale.

### Suffix array

Prefix-doubling construction with counting sort, O(n log n). Documents are
concatenated with separator id 0, which no pattern contains, so matches cannot
cross document boundaries. Separators sort before every token and before each
other by position, so a suffix comparison stops at the end of its document:
two suffixes that agree up to there sort by document. That makes the order the
same whether documents sit in one store or in several shards. Occurrence
lookup is two binary searches;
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
  All are raw little-endian Int32. An FM-index store has its own arrays instead (see
  [Large corpora](#large-corpora)).
- **Strings:** store name, document ids and vocabulary as small JSON
  sections, and the documents' text as one UTF-8 section.
- **Shard:** for a shard of a larger corpus, its number, the shard count and
  the corpus-wide index of its first document.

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
  these files. Tagged sections let a later version add one without moving
  the others.

The store itself now keeps tokens as these flat arrays rather than token
objects, so a freshly built store also uses less heap.

Format version 2 added the shard section and the separator order above.
Version 1 files are refused with "rebuild the index". Version 3 is an
FM-index store (see [Large corpora](#large-corpora)); suffix-array stores are
still written as version 2.

### Large corpora

Two things let a corpus outgrow the heap
([#27](https://github.com/EthanThatOneKid/syzygy/issues/27)): memory-mapped
loading and shards, and an FM-index makes the index itself several times
smaller.

**Memory-mapped loading.** `Store.load(path, { mmap: true })` maps the file
with `Bun.mmap` (a private mapping, so nothing can write back to it). The
token arrays are views into the mapping, so they live in the OS page cache,
not the heap: they take resident memory only once read, and the OS can drop
them under pressure. Document text is decoded when a span first reads it,
and only the 256 most recent texts are kept. The vocabulary and document ids
are still decoded on load.

The trade-offs:

- **No checksum by default.** Checking the CRC reads every byte, which undoes
  the point of mapping. The header, versions, length and section bounds are
  still checked, so a truncated or foreign file fails at load.
  `verify: true` (CLI `--verify`) restores the full check. Without it, flipped
  bits in the token arrays go unnoticed, and a corrupt document text fails
  only when a span first reads it.
- **Do not change a mapped file.** Truncating it while it is mapped is
  undefined behaviour (on Linux, a `SIGBUS`). Write a new file and swap it in.
- **Not on Windows.** Bun 1.4.5 has `Bun.mmap` but throws "not supported on
  Windows", so `mmap` gives a clear error there and a normal load is the only
  option.

**Shards.** `buildShards(name, documents, shardTokens)` splits a corpus into
stores of at most `shardTokens` positions each, never splitting a document.
`ShardedStore` searches them as one store with one name, so provenance looks
the same as from a single store. Positions are numbers, not Int32, so the
corpus can pass 2^31 tokens while each shard stays under it; the per-shard
format did not change.

Shards are built in turn with one growing vocabulary, so a token has the same
id in every shard and each shard's vocabulary is a prefix of the last one's.
Loading checks that, and that the shard numbers and document counts line up,
so shards from different builds, a missing shard, or a reordered set fail
with an error. Loaded shards share one vocabulary array.

A lookup searches each shard and merges the hits in corpus-wide suffix order
(token by token, then by document at a separator). With the separator order
above, that is exactly the range a single store would have, so counts,
occurrences and candidates match. The one difference is sampling: when a
pattern occurs more than `maxOccurrences` times (400), a single store samples
its whole range evenly, while a sharded store gives each shard a share in
proportion to its count and samples each range evenly. Both read the same
number of occurrences, but not the same ones, so candidates, their counts and
the output can differ on large corpora. Picking a single store's exact sample
would mean selecting ranks across shards, many suffix comparisons per lookup.
Tests check exact equality on corpora under that limit and the sample size
above it.

Each lookup costs one binary search per shard, so generation slows as shards
are added.

**FM-index (experimental).** `Store.build(name, docs, { backend: "fm-index" })` (CLI
`--backend fm-index`) swaps the five per-token arrays for an FM-index
(`src/fm_index.ts`). Results are identical: the same ranges, positions,
candidates, spans and `generate` output, built, loaded, mapped or sharded.
What it keeps:

- **The BWT in a wavelet matrix.** One bitvector per bit of a token id (15
  for a 20,000-word vocabulary), each with a 32-bit count every 256 bits.
  Backward search reads a pattern right to left, two rank queries per level
  per token. The longest suffix match extends one token at a time instead of
  binary-searching lengths.
- **Sampled suffix array.** Rows whose position is a multiple of 16, and every
  row that starts a document. Locate walks LF steps to the nearest sample, at
  most 15. Separators sort by position, so LF across one would be wrong;
  sampling every document start means locate never crosses one.
- **Sampled token offsets.** The character offset of every 16th token. To read
  a span, the store re-tokenizes the document text from the nearest sample:
  the text is in the file anyway, and it gives the values and exact offsets.
  Provenance is unchanged, because the offsets come from the same tokenizer
  run over the same text. The tokenizer pattern has no lookbehind, so starting
  a scan at a token gives the same tokens as starting at the document.
- **Document offsets.** A position's document is a binary search over them.

On a 1M-token synthetic corpus that measured 2.8 bytes per token instead of
20: 2.1 for the wavelet matrix, 0.26 for sampled positions, 0.25 for sampled
offsets, 0.14 for the sampled-row bitvector. With the text, the file is 9.5
bytes per token instead of 26.6. One rate, `sampleRate`, sets both samples;
lower is faster and bigger. The BWT is built from the suffix
array, so building needs the same memory as before, then drops the arrays.

The cost is speed. Every candidate occurrence pays up to 15 LF steps and a
short re-tokenization, where the suffix array reads two arrays. Measured
numbers are in the README's Performance section.

Files: a suffix-array store is still written as format version 2, unchanged,
so older readers read it. An FM-index store is version 3, with its own
sections, so an older reader rejects it by version ("rebuild the index")
instead of calling it corrupt. Section tags alone would not do that: a
version 2 reader would report a missing section. The header has no spare
field for a backend tag, and the version is what older readers check.

### Candidate generation and scoring

Candidates are gathered at the longest match and the next few backoff levels,
from every store, grouped by normalized span text with occurrence counts.
Merging backoff levels is what gives the heads a real choice: the longest match
is the most faithful continuation, shorter matches provide the stitches. Score:

```
4·continuity + 0.7·frequency + 1.2·relevance + 1.0·copy − 2.5·antiLoop
```

where continuity is 1 at the step's longest match (across all stores) and 0.2
less per backoff level below it, frequency is log occurrence
count normalized within the step, relevance is prompt-keyword overlap over
√span-length, copy is 1 for context-store spans, and anti-loop is the fraction
of the span's token trigrams already emitted (1 for an exact repeat). Greedy by
default; `temperature > 0` samples from a softmax over the top candidates with a
seeded PRNG.

Continuity used to be match length over `maxMatch` (24) at weight 2.2. A
5-token prompt then gave the longest match at most 0.46 over a backoff span,
and frequency and relevance often outweighed it. Scoring continuity against the
step's own longest match raised agreement from 0.7276 to 0.831 on the core eval
and from 0.519 to 0.952 on 1.1M tokens of novels (`eval/books.ts`). A hard
filter to the longest level scored the same on both, but this keeps backoff: a
span one level down still wins when the longest match would repeat emitted text
(anti-loop 2.5 against 0.8 of continuity) (#42).

Known weakness: greedy longest-match decoding will happily recite a document
verbatim for as long as the context keeps matching. That is faithful, and
sometimes exactly what you want (code, quotes), but beam search over spans with
a diversity term is the obvious next step for prose.

### Lanes

- **Math** — recursive-descent parser over BigInt fractions. Decimals are exact
  (`0.1 + 0.2 = 3/10`). Integer exponents only; anything that cannot be exact is
  rejected rather than approximated.
- **Synthesis** — a small program library (sums, products, extrema, filtered and
  alternating sums, …) plus affine fits `a·f(xs) + b`, verified against every
  example. Plain programs beat affine ones. Within that tier, every fitting
  program runs on eight fixed probe inputs: if any two disagree, the result is
  an `ambiguous` refusal naming the probe, as FlashFill asks the user for one
  more example. If they all agree, a simplicity prior (fewer negative signs,
  then smaller constants) picks which equivalent program to show, which never
  changes the outputs. Single-expression functions over integer lists, same
  stated limit as the original.
- **Web** — `fetchPages` (`src/web.ts`) fetches each URL with the standard
  `fetch`, so it runs on every runtime. It follows redirects itself
  (`redirect: "manual"`) so it can count them and check each hop's scheme
  and address, reads the body through a byte counter so a missing or false
  `content-length` cannot get past the size limit, and decodes with the
  header's charset, else a `<meta charset>`, else UTF-8. HTML goes through a
  small extractor: a linear scan over tags (quoted attributes respected, an
  unterminated quote ends the document rather than causing a rescan) that
  drops raw-text elements (`script`, `style`, `title`, ...) and skipped
  subtrees (`head`, `nav`, `svg`, `template`, ...), turns block elements
  into paragraph breaks, collapses whitespace outside `<pre>`, and decodes
  numeric and common named entities. The text it returns is the document's
  text, so `page.text.slice(start, end)` reproduces each quote. Its limits
  are honest ones: no CSS, no JavaScript, no boilerplate detection beyond
  `<nav>`, and no repair of misnested markup.
  The pages are indexed per request as the "web" store, which gets the copy
  head like context. They are not saved: the store lives for one
  `generate` call.
- **Code** — fenced blocks and bare function declarations extracted from corpus
  documents, ranked by keyword overlap (camelCase-aware), then executed against caller-supplied tests in an isolated subprocess. First full pass wins; the number
  rejected first is reported.

### Runtimes

No module imports a Node built-in at the top. Functions that touch files or
processes fetch `node:fs`, `node:os` or `node:path` when called, through
`process.getBuiltinModule` (`src/builtins.ts`). So the library loads in a
browser or a Cloudflare Worker, and only those functions fail there, with an
error that names the missing module. `getBuiltinModule` is synchronous, so sync
APIs such as `selectCodeRunner` keep their signatures, and it is not an import,
so bundlers have nothing to resolve or stub. Node gained it in 22.3 and 20.16;
Bun and Deno have it.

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
- The web lane makes requests to URLs the caller chooses. It is off unless
  the caller passes URLs, and off on the server unless started with
  `--allow-web`. Each fetch is limited: http(s) only, no credentials, no
  cookies or referrer, 2 MiB, 10 s, 5 redirects, text types only. The main
  risk is server-side request forgery: a caller makes the server fetch an
  internal address, such as a cloud metadata endpoint. By default every hop
  is checked against private, loopback, link-local, CGNAT, multicast and
  reserved ranges, IPv4 inside IPv6 included. Where the runtime cannot
  resolve names (browsers, Workers), only IP literals and `localhost` are
  caught, and each page's `addressCheck` says which check ran. The check and
  the fetch each resolve the name, so DNS rebinding can slip between them;
  a public deployment still needs an egress firewall.
- Fetched text is corpus text: data, copied and cited, never executed.

## Evaluation plan

Self-reported numbers are how we got here, so Syzygy's should be reproducible: a
known-answer set over a fixed public corpus, a synthesis set with hidden tests,
and a coverage/refusal set (prompts the corpus cannot answer, where refusing is
the correct behavior). `bun run eval` runs these suites in CI, graded against
a committed baseline; see [Evaluation](README.md#evaluation). They are small and
written by the author, so treat a score as a regression guard, not proof of
quality.
