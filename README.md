# Syzygy

**A zero-weights language engine.** No neural network, no training run, no GPU.
Syzygy writes by finding real spans in a corpus you give it, steering with
explicit scoring heads, and citing the exact document and character offsets
every span came from. When the corpus does not cover a prompt, it refuses
instead of inventing text.

The name is a real word: see [The name](#the-name).

> Status: experimental, v0.3 (Bun; v0.1 was Deno). The engine, CLI, HTTP
> API, lanes and [AI SDK integration](integrations/ai-sdk) work. CI runs the
> tests and a scored [evaluation](#evaluation) on every push and pull request.
> Large corpora can be sharded, memory-mapped (Linux and macOS) and indexed
> as a compact FM-index. Planned work, in
> priority order, is in [#36](https://github.com/EthanThatOneKid/syzygy/issues/36). See
> [Strengths and limitations](#strengths-and-limitations).

## Quickstart

The CLI requires [Bun](https://bun.sh) 1.x. There are no dependencies to
install. To use syzygy as a library from Bun, Node or Deno, see
[Library use](#library-use).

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

Pages work the same way. Pass URLs, and syzygy fetches them, extracts their
text, and cites each span as `web:<url>` with offsets into that text:

```sh
bun run start --prompt "This domain is for use" --url https://example.com/
```

There is no web search: syzygy fetches only the URLs you give it. See
[Web lane](#web-lane) for the limits.

Index a large corpus once and load it on later runs, with no re-tokenizing or
re-sorting:

```sh
bun run start --corpus ~/notes --save-index notes.syz
bun run start --index notes.syz --prompt "The lighthouse keeper writes"
```

The file keeps the exact text it was built from, so citations stay correct even
if the folder changes. A file from another format or tokenizer version, or a
truncated or corrupt one, is rejected with an error.

For a corpus too big for the heap, split the index into shards and
memory-map them (Linux and macOS; Bun cannot map files on Windows):

```sh
bun run start --corpus ~/notes --save-index notes/ --shard-tokens 50000000
bun run start --index notes/ --mmap --prompt "The lighthouse keeper writes"
```

Shards are searched as one store, with the same citations. `--mmap` skips the
checksum unless you add `--verify`.

`--backend fm-index` (experimental) builds a compressed index instead of a
suffix array. The
file is about a third the size and output is identical, but generation is
about 2 to 3 times slower (see [FM-index](#fm-index)):

```sh
bun run start --corpus ~/notes --save-index notes.syz --backend fm-index
```

See [DESIGN.md](DESIGN.md#large-corpora) for the trade-offs.

The other lanes:

```sh
# Exact rational arithmetic — never a rounded float
bun run start --math "2/3 + 5/7"
# 2/3 + 5/7 = 29/21 (1.380952380952381)

# Program synthesis from examples, verified against every one
bun run start --synth "[1,2,3] -> 14; [4,5] -> 41"
# sum(e * e)
# (xs) => xs.reduce((a, e) => a + e * e, 0)
# verified against 2 examples

# Examples that fit programs which disagree are refused, not guessed (exit 2)
bun run start --synth "[1,2] -> 7; [3] -> 7"
# ambiguous: 2 * sum(e) + 1 and -1 * sum(e) + 10 both fit, but give 11 and 5 for [5]. Add an example for [5].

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

The server fetches pages only if you start it with `--allow-web`. Then
`/generate` takes `"urls": [...]`, and the response adds
`web: { pages, errors }`, with each page's extracted text.

## Web UI

[`web/`](web) is a page that runs the engine in your browser, with no server.
Try it at [syzygy.etok.me](https://syzygy.etok.me).
Type a prompt and generate. Each span of output is highlighted; pick one by
mouse or keyboard to see its exact characters in the source document, its
per-head scores and its match length. Refusals say so.

```sh
bun run ui          # dev server at http://localhost:3000
bun run ui:build    # static files in web/dist/, ready to host anywhere
bun run ui:deploy   # build and deploy to syzygy.etok.me (wrangler.jsonc)
```

It starts with `examples/corpus`. Add your own files, paste a document, or drop
files on the page. Context documents (the copy lane), temperature, seed and max
tokens are in the form. The UI is static files with no backend, and it is not part of the package.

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

- **The corpus is the model.** Each store is one suffix array over the token
  ids of its documents (or an FM-index built from it, which finds the same
  ranges). Any context, however long, is a contiguous range in
  that array, found by binary search. This is the infinity-gram idea: find
  the longest suffix of the context that occurs in the corpus. Each step
  takes candidates from that match and from up to 4 shorter ones, never
  below `minMatch`.
- **Spans, not tokens.** A candidate is the text that followed a matching
  context somewhere in the corpus. It ends at a sentence boundary or after
  `spanTokens` tokens (default 12), whichever comes first. Generation
  stitches spans together. Novelty comes from the stitching; fluency comes
  from real text.
- **Heads, not logits.** Five heads score each span:
  - continuity rewards the step's longest match: 1 there, 0.2 less per
    backoff level, so greedy decoding keeps the longest match unless
    another head outweighs it;
  - frequency rewards spans the corpus uses often;
  - relevance rewards overlap with the prompt's content words;
  - copy rewards spans from caller-supplied context;
  - anti-loop penalizes repetition.

  The weights are plain numbers you can override, and every span reports
  its per-head breakdown.

- **Provenance on every span.** Each span records its store, document,
  character offsets and exact quote. `doc.text.slice(start, end)` always
  reproduces the quote.
- **Refusal instead of invention.** If no context match of at least
  `minMatch` tokens exists, generation stops with `insufficient-coverage`.
  If that happens before any text, the result is a refusal (CLI exit code
  2). If it happens later, the text so far is kept (exit code 0).

### Lanes

| Lane      | What it does                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------- |
| Library   | Span decoding over your corpus, as above.                                                      |
| Context   | Your prompt-side documents become a copy-boosted store.                                        |
| Math      | Exact BigInt rational arithmetic behind a small parser. No `eval`.                             |
| Synthesis | Enumerates programs that fit every example. Refuses if they disagree; else shows the simplest. |
| Code      | Retrieves candidate implementations, runs them in an isolated subprocess, first pass wins.     |
| Web       | Fetches the URLs you give it; their text becomes a copy-boosted store cited by URL.            |

By default the code lane is not a sandbox. It runs each candidate in a Bun
subprocess with a temp working directory, no inherited secrets in its
environment, and a 10-second timeout. Bun has no runtime permission model, so
candidate code can still read and write your files and use the network.

To confine it, pass an OS-sandbox runner. `selectCodeRunner` picks the
strongest one available and says which. With `requireSandbox: true` it throws
instead of falling back to process isolation.

```ts
import { selectCodeRunner, verifyCode } from "syzygy";

const { runner, kind } = selectCodeRunner({ requireSandbox: true }); // kind: "bubblewrap" on Linux
const verified = await verifyCode(candidates, tests, runner);
```

| Platform | Runner       | Confined                                                                                                                            | Not confined                        |
| -------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Linux    | bubblewrap   | Network. Filesystem: read-only root with only `/usr`, system libraries and Bun; `$HOME` absent; temp dir is the only writable path. | CPU and memory, beyond the timeout. |
| macOS    | sandbox-exec | Network. Writes outside the temp dir.                                                                                               | File reads. CPU and memory.         |
| Windows  | none         | Nothing beyond process isolation.                                                                                                   | Files and network.                  |

bubblewrap needs `bwrap` on `PATH` and unprivileged user namespaces; on
Ubuntu, install it with `apt-get install bubblewrap`. See [DESIGN.md](DESIGN.md).

### Web lane

The web lane is the only part of syzygy that uses the network, so it is off
until you pass URLs (`--url`, `fetchPages`) or start the server with
`--allow-web`. Each fetch:

- uses http or https only, and refuses URLs with a user name or password;
- sends no cookies, credentials or referrer;
- accepts `text/html`, `application/xhtml+xml` and `text/plain` only;
- reads at most 2 MiB, follows at most 5 redirects, and stops after 10 s;
- refuses private, loopback, link-local and other non-public addresses,
  including on every redirect (`--allow-private` or
  `blockPrivateAddresses: false` turns this off).

The address check stops a caller from making syzygy fetch internal services
(server-side request forgery). It is complete only where the runtime can
resolve host names: Node, Bun and Deno. In browsers and Workers it can catch
only IP literals and `localhost`; pass a `lookup` function to resolve names
there. The check resolves the name before the fetch, and the fetch resolves
it again, so a DNS server that changes its answer in between (DNS rebinding)
can get past it. Put an egress firewall in front of a public server.

HTML becomes text without a parser dependency: scripts, styles, `<nav>` and
similar are dropped, block elements become paragraph breaks. It does not run
JavaScript or apply CSS, so pages built by scripts come out empty and hidden
text stays. Headers, footers and sidebars that are not `<nav>` stay too.

## Library use

Install syzygy from GitHub. It is not on npm.

```sh
bun add github:EthanThatOneKid/syzygy
npm install github:EthanThatOneKid/syzygy
pnpm add github:EthanThatOneKid/syzygy
```

To pin a version, add a tag or full commit SHA:
`github:EthanThatOneKid/syzygy#<tag-or-sha>`. Import the core from `syzygy`
and the [AI SDK integration](#vercel-ai-sdk) from `syzygy/ai-sdk`. The
compiled JavaScript and types are committed in `dist/`, so nothing builds at
install and TypeScript needs no extra settings.

Deno cannot install GitHub dependencies, so it imports the TypeScript
source by URL. Map both names in `deno.json`, pinned to a commit SHA:

```json
{
  "imports": {
    "syzygy": "https://raw.githubusercontent.com/EthanThatOneKid/syzygy/<sha>/mod.ts",
    "syzygy/ai-sdk": "https://raw.githubusercontent.com/EthanThatOneKid/syzygy/<sha>/integrations/ai-sdk/mod.ts"
  }
}
```

For `syzygy/ai-sdk`, also run `deno add npm:ai npm:zod`. `Store` files need
`--allow-read` and `--allow-write`; `ai` needs `--allow-env` and
`--allow-sys`.

### Runtimes

CI installs each commit from GitHub into a fresh project on every cell
below and runs `generateText` through `syzygy/ai-sdk`. On Node, Bun and Deno
it also type-checks a TypeScript consumer. In browsers and Workers it bundles
both subpaths and checks that `Engine.generate` and `generateText` with
`createSyzygy` return text that quotes the corpus at the cited offsets.

| Runtime                                                    | Windows  | macOS    | Linux                     |
| ---------------------------------------------------------- | -------- | -------- | ------------------------- |
| Node 24 (npm, pnpm 12)                                     | yes      | yes      | yes                       |
| Bun 1.4.5                                                  | yes      | yes      | yes                       |
| Deno 2                                                     | yes      | yes      | yes                       |
| Browser (esbuild bundle, Playwright)                       | Chromium | Chromium | Chromium, Firefox, WebKit |
| Cloudflare Workers (`wrangler dev`, without nodejs_compat) |          |          | yes                       |

CI runs Node 24. The file features use `process.getBuiltinModule`, which
needs Node 20.16+ or 22.3+, so `engines` in `package.json` asks for those.

Some features need more than the core. Where they are missing, they throw an
error that names what is missing, such as `Store.save needs node:fs/promises`
or `needs Bun`. Importing syzygy needs neither.

| Every runtime, browsers and Workers included                                                                                                                                | Node, Bun and Deno                                                                           | Bun only                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `Engine`, `Store` and `ShardedStore` in memory (`toBytes`, `fromBytes`, `buildShards`), math, synthesis, `fetchPages`, `createHandler`, `createSyzygy` from `syzygy/ai-sdk` | Files: `save`, `load` and `indexFilesIn`. The rest of `syzygy/ai-sdk`, such as `syzygyTools` | The CLI and `--serve`, the code lane (`verifyCode`, `selectCodeRunner` and `syzygyTools` with `code: true`), `mmap` loading |

`fetchPages` checks resolved addresses only on Node, Bun and Deno (see
[Web lane](#web-lane)). In a browser, a page can fetch only what CORS
allows, and the browser hides redirect targets, so a URL that redirects
fails with `redirect-hidden`; pass the final URL.

`mmap` loading also does not work on Windows, even under Bun. To ship an index
to a browser or Worker, fetch the bytes and pass them to `Store.fromBytes`.

```ts
import { Engine } from "syzygy";

const engine = Engine.fromDocuments([
  { id: "tides.md", text: "The tide comes in over the wet sand..." },
]);

const result = engine.generate("The tide comes in", { maxTokens: 40 });
console.log(result.text);
console.log(result.spans[0].source); // { store, document, start, end }
console.log(result.spans[0].heads); // per-head score breakdown
```

Options include:

- `temperature`: 0 is greedy; above 0 samples from a softmax over the top 24
  span scores.
- `seed` for reproducible sampling.
- `minMatch`/`maxMatch` for the backoff window (`maxMatch` defaults to 24).
- `spanTokens`, the longest span in tokens (default 12).
- `weights` for the heads. Defaults: continuity 4, frequency 0.7, relevance
  1.2, copy 1, anti-loop 2.5. Lower continuity to stitch from shorter
  matches more often.
- `contextDocuments`.

Fetch pages into a temporary web store. Each document's id is the page's
final URL, and `page.text` is the text its spans' offsets point into:

```ts
import { fetchPages } from "syzygy";

const web = await fetchPages(["https://example.com/"]);
const result = engine.generate("This domain is for use", {
  webDocuments: web.documents,
});
const span = result.spans[0]; // span.source: { store: "web", document: "https://example.com/", ... }
const page = web.pages.find((p) => p.finalUrl === span.source.document)!;
page.text.slice(span.source.start, span.source.end) === span.quote; // true
```

A URL that fails does not throw: it is listed in `web.errors` with a code
such as `blocked-address`, `too-large` or `timeout`. Options set the limits
(`maxBytes`, `timeoutMs`, `maxRedirects`, `maxPages`,
`blockPrivateAddresses`) and can supply `fetch` and `lookup`.

Save a store and load it later instead of rebuilding it:

```ts
import { Engine, Store } from "syzygy";

await new Store("corpus", documents).save("corpus.syz");
const engine = new Engine([await Store.load("corpus.syz")]);
```

`store.toBytes()` and `Store.fromBytes(bytes)` do the same without a file. A
loaded store gives the same results as a freshly built one.

## Vercel AI SDK

[`integrations/ai-sdk`](integrations/ai-sdk) connects syzygy to the AI SDK in
two independent ways. Use either one alone, or both. Import it from
`syzygy/ai-sdk` and install `ai@^7` next to syzygy, e.g.
`npm install github:EthanThatOneKid/syzygy ai zod`. The core needs neither.

### Syzygy as the model

`createSyzygy` makes syzygy the model: no LLM and no API key. With no tools,
it continues the prompt from your corpus:

```ts
import { generateText, isStepCount, jsonSchema, tool } from "ai";
import { Engine } from "syzygy";
import { createSyzygy } from "syzygy/ai-sdk";

const engine = Engine.fromDocuments([
  { id: "tides.md", text: "The tide comes in over the dark rocks..." },
]);
const syzygy = createSyzygy({ engine });

await generateText({ model: syzygy(), prompt: "The tide comes in over" });
// → "the dark rocks and lifts the boats in the harbor.", cited as corpus:tides.md
```

Give it your own tools, and it calls them like any model would. Allow two
steps: one to call the tool, one to answer from its result.

```ts
const weather = tool({
  description: "Get the weather for a city.",
  inputSchema: jsonSchema<{ city: string }>({
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  }),
  providerOptions: {
    syzygy: { answer: "{input.city}: {temperatureC}°C and {conditions}." },
  },
  execute: async ({ city }) => ({ temperatureC: 21, conditions: "sunny" }),
});

await generateText({
  model: syzygy(),
  tools: { weather },
  stopWhen: isStepCount(2),
  prompt: "what's the weather in Lisbon?",
});
// → weather({ city: "Lisbon" }), then "Lisbon: 21°C and sunny."
```

### Syzygy's tools, for any model

`syzygyTools(engine)` is a set of AI SDK tools: corpus search, exact math,
function synthesis and verified code. Each result comes back cited or
verified. Give them to any model, such as an LLM:

```ts
import { syzygyTools } from "syzygy/ai-sdk";

await generateText({
  model: "anthropic/claude-sonnet-5.5",
  tools: syzygyTools(engine),
  stopWhen: isStepCount(5),
  prompt: "What happens when the tide comes in? Cite the source.",
});
```

There is no web tool yet. A model could pick URLs from untrusted text, so
fetch pages yourself with `fetchPages` and pass `web.documents` to the
engine.

They also work with syzygy as the model: "what is 2/3 + 5/7?" calls
`exactMath` and answers "2/3 + 5/7 = 29/21". Syzygy handles its own tools a
little differently from yours; see
[Syzygy's tools and your tools](integrations/ai-sdk#syzygys-tools-and-your-tools).

A request with several asks gets several calls. "convert 10 km to miles and
what is 2/3 + 5/7" makes both calls in one step. "what is 2/3 + 5/7, then
convert it from km to miles" chains: the second call copies the first
result's value and cites it. Syzygy splits only at clear separators and only
when every part routes; otherwise it makes one call, as before. See
[Several asks](integrations/ai-sdk#several-asks).

### How well syzygy calls tools

As the model, on a hold-out set of 50
requests (with unit abbreviations declared as aliases):

| Requests                      | Result                               |
| ----------------------------- | ------------------------------------ |
| worded like the tool's schema | 20/20 right tool and arguments       |
| reworded                      | 13/24 right; the rest mostly no call |
| out of scope                  | 6/6 got no call                      |
| any request                   | 1 wrong call in 44                   |

On 24 multi-call requests (with aliases), it got 10/10 parallel and 5/5
chained requests right and split none of the 6 that must stay one call. That
set was written with the feature, so it is a check, not a hold-out score.

The author wrote both small test sets. The last gains came from phrasings
added after the hold-out set had been seen; the integration's README has the
caveats. An LLM would get nearly every reworded request right.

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
span, about 9 tokens on average. The table is from v0.2.1. Runs of v0.3 interleaved
with v0.2.1 were within noise.

A saved index loads more than 10 times faster than it builds. `bun run bench`
also saves the index, loads it back, and runs generation on the loaded copy;
its output digests match a freshly built index. Medians of three runs on the
same machine, which was busy with other work, so build times varied (7 to 14s
for the 5.3M-token corpus):

| Corpus                 |    Tokens | Index build | Index load | Index file |
| ---------------------- | --------: | ----------: | ---------: | ---------: |
| `examples/corpus`      |       807 |      <0.01s |      0.01s |      22 KB |
| synthetic, 2,000 files | 1,069,691 |       1.19s |      0.10s |    26.6 MB |
| synthetic, 8,000 files | 5,304,744 |       9.25s |      0.66s |   131.7 MB |

The synthetic corpora are random sentences over a 20,000-word Zipf vocabulary,
a third of the files with CRLF line endings. The file takes about 25 bytes per
token: 20 for the token arrays, the rest for the text.

The index lives in the JS heap. Measured after garbage collection on the
synthetic corpora, a built index takes about 50 MB per million tokens and a
loaded one about 30 MB. Before index files, tokens were stored as objects, and a
built index took about 115 to 120 MB per million tokens.

### Large corpora

A memory-mapped index loads in a few hundredths of a second and keeps almost
nothing private. Measured with `bench/memory.ts` on synthetic corpora from
`bench/make_corpus.ts`, medians of three runs, on the same Intel Core Ultra 7
256V with Bun 1.4.5 under Linux (WSL 2, 3 GB of memory). Private memory is
`RssAnon`: what the process itself holds.

| Tokens     | Load, copy | Load, mmap | Private memory after load, copy | Same, mmap |
| ---------- | ---------: | ---------: | ------------------------------: | ---------: |
| 1,000,279  |      0.12s |      0.01s |                           44 MB |      10 MB |
| 5,000,506  |      0.45s |      0.02s |                          179 MB |      13 MB |
| 20,000,476 |      1.94s |      0.04s |                          689 MB |      27 MB |

After 20 prompts of 200 tokens on the 20M-token index, the mapped process
held 42 MB of private memory and 520 MB of file pages, against 702 MB private
for the copy. File pages are the OS page cache: shared, and dropped and
reread under pressure. Mapping costs speed, because document text is decoded
when cited and pages fault in on first read: greedy generation ran at about
28k tokens/s mapped against 49k copied.

Sharding splits the build and lifts the 2^31-token limit of one store. On the
same machine, one bench run each:

| Tokens     | Build, 1 store | Build, 4 shards | Greedy, 1 store | Greedy, 4 shards |
| ---------- | -------------: | --------------: | --------------: | ---------------: |
| 1,000,279  |          0.81s |           0.66s |      ~73k tok/s |       ~56k tok/s |
| 5,000,506  |          5.41s |           3.73s |      ~46k tok/s |       ~37k tok/s |
| 20,000,476 |         31.75s |          28.41s |      ~49k tok/s |       ~40k tok/s |

Greedy rates are medians from `bench/memory.ts` on loaded (copied) indexes.
Each lookup searches every shard, so four shards are slower. Built, loaded
and mapped stores gave the same output digests in `bun run bench`. Sharded
output differed on these corpora, because common patterns occur more than
400 times and then each shard samples its own share; under that limit the
results are identical (see [DESIGN.md](DESIGN.md#large-corpora)).

Throughput falls slowly as the corpus grows, because lookups are binary
searches over the suffix array. Before v0.2.1, each lookup copied every
occurrence of a pattern. On the 14M-token corpus, that held greedy decoding
to about 5.8k tokens/s and sampling to about 11.4k.

### FM-index

Experimental and opt-in; the suffix array stays the default because it is
faster. `--backend fm-index` (library: `Store.build(name, docs, { backend:
"fm-index" })`, or as the last argument of `buildShards`) trades speed for
size. Measured on the same synthetic corpora, Intel Core Ultra 7 256V, Bun
1.4.5. File sizes are from `--save-index`. Load, private memory (`RssAnon`)
and greedy rates are medians of three `bench/memory.ts` runs under WSL 2:

| Tokens    | Backend      | Index file | Load, copy | Private after load, copy | Greedy, copy | Greedy, mmap |
| --------- | ------------ | ---------: | ---------: | -----------------------: | -----------: | -----------: |
| 1,000,279 | suffix array |    26.7 MB |      0.06s |                    44 MB |  ~102k tok/s |   ~85k tok/s |
| 1,000,279 | FM-index     |     9.5 MB |      0.04s |                    28 MB |   ~47k tok/s |   ~40k tok/s |
| 5,000,506 | suffix array |   132.6 MB |      0.29s |                   179 MB |   ~82k tok/s |   ~60k tok/s |
| 5,000,506 | FM-index     |    46.3 MB |      0.14s |                    94 MB |   ~27k tok/s |   ~22k tok/s |

The index itself shrinks from 20 bytes per token to about 2.8; the rest of
the file is the documents' text, which both keep. Builds take about as long
(5M tokens, Windows, medians of three: 4.67s suffix array, 3.86s FM-index;
1M: 0.52s and 0.66s). `bun run bench` gives the same output digests for both
backends, built, loaded and in 4 shards, on 1M and 5M tokens. The 20M-token
FM-index run was stopped when the machine ran low on memory, so it is not
measured.

Where it loses: generation is 2 to 3 times slower (worse on the larger
corpus), mapped or not, and four FM-index shards are slower again. Where it
wins: a third of the file size and about half the private memory after a
copied load.

## Strengths and limitations

### Strengths

- **Every word is traceable** to a document and character offsets. Through
  the AI SDK, answers built from tool results cite every piece too.
- **It refuses instead of inventing** when the corpus doesn't cover a
  prompt.
- **Exact where it counts.** Math is exact rational arithmetic ("29/21", not
  1.38...). Synthesized programs fit every example given, and examples that
  don't decide the function are refused. Code is only returned after it
  passes every test.
- **Cheap and private.** No GPU, no API key, no weights to download, no
  dependencies in the core, and no network unless you pass URLs. Tens of thousands of tokens per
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
- **Brittle to paraphrase.** Matching is on exact words, ignoring case,
  with light extra normalization in the AI SDK router. Reworded tool requests often get no
  call; see [Vercel AI SDK](#vercel-ai-sdk).
- **Fluency is borrowed.** Output is stitched from real spans, so it reads
  well within a span but can jump between topics at the seams. Stitching is
  greedy, one span at a time ([#31](https://github.com/EthanThatOneKid/syzygy/issues/31)),
  and prefers the longest match ([#42](https://github.com/EthanThatOneKid/syzygy/issues/42)),
  so it tends to recite a passage until the passage ends or would repeat.
- **Copied verbatim.** Only index text you have the right to use, and mind
  the license of any corpus you ship. Provenance makes attribution possible;
  it does not grant rights.
- **English-shaped tokenizer.** Words are runs of ASCII letters, digits and
  `_`, with an optional contraction ("don't").
  Accented letters and non-Latin scripts are split into single characters
  ("café" is `caf` + `é`), so matching in other languages is poor.
- **Big indexes, or slower small ones.** A suffix-array index takes about
  25 bytes per token on disk. The FM-index takes about 9 (most of it the
  text), but generates 2 to 3 times slower. Memory-mapped shards keep either
  out of the heap: on 20M tokens, a mapped suffix-array load took 0.04s and
  27 MB of private memory, against 1.94s and 689 MB copied. Building still
  needs the full suffix array in memory, mapping needs Linux or macOS, and a
  lookup gets slower with each shard.
- **The code lane is not a sandbox by default.** It isolates the process
  only, unless you pass an OS-sandbox runner (Linux, macOS). Windows has none.
  See [Lanes](#lanes) and [#33](https://github.com/EthanThatOneKid/syzygy/issues/33).
- **Narrow lanes.** Math has no variables or functions. Synthesis picks from
  a small fixed library of list-to-number programs (`sum(e)`, `max(e)`,
  `first + last`, ...), so it can't find anything outside it. Ambiguity is
  checked on eight fixed probe inputs, so two programs that differ only
  elsewhere still count as one. The code lane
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
- Corpora that aren't English-like text.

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
  a shorter context when a longer one is unseen. Syzygy also uses shorter
  contexts, but it pools candidates from the longest match and up to 4
  shorter ones, not only when the longer one fails, and scores the shorter
  ones lower.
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
  simplest first and keep one that fits every example. Like FlashFill, it
  asks for the output of an input that would tell fitting programs apart
  instead of guessing.
- **Eclipse 1.** Syzygy is a clean-room, open-source take on
  [Eclipse 1](https://failure.fail/), a hosted zero-weights language engine.
  Its public page describes infinity-gram span decoding over a suffix array,
  four steering heads, and execution-verified code. Eclipse doesn't appear to
  publish its source, and nothing here is copied from it.
  [DESIGN.md](DESIGN.md) separates what its page claims, what we inferred,
  and what we chose differently. Syzygy adds provenance on every span,
  refusal on insufficient coverage, inspectable head scores, and a fifth head
  (frequency). Syzygy is not affiliated with Eclipse or failure.fail.

## Development

```sh
bun test          # no dependencies
bun check         # type-check
bun fmt           # format
bun run eval      # score the core against eval/baseline.json
bun run bench     # throughput on examples/corpus, or pass a folder
```

`bun test` runs the core tests only (see `bunfig.toml`). The AI SDK
integration has its own tests and its tool-calling eval:

```sh
cd integrations/ai-sdk && bun install && bun test && bun run eval
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs all of these
except the benchmark, plus `bun fmt --check`, on every push to `main` and every
pull request.

### Evaluation

`bun run eval` scores five suites over the shipped corpus. It is deterministic
(greedy decoding, fixed cases) and exits 1 if any suite scores below
[`eval/baseline.json`](eval/baseline.json).

| Suite          | What a case checks                                           | Baseline |
| -------------- | ------------------------------------------------------------ | -------: |
| `continuation` | a prompt with one right answer continues with it             |      6/6 |
| `refusal`      | uncovered prompts refuse, covered ones don't                 |      7/7 |
| `math`         | exact answers, and rejection of anything not arithmetic      |    13/13 |
| `synthesis`    | examples give the expected program, or refuse when ambiguous |    18/18 |
| `agreement`    | how much of the source text greedy decoding reproduces       |    0.831 |

**Agreement** is the quality score for continuations. Each prompt is the first
5 tokens of a sentence in `tides.md` or `garden.md`; the reference is the 20
tokens that follow it there. A case scores the share of the reference the
output matches before it first diverges, and the suite is the mean over 29
cases. It also reports, ungated, the share of exact cases, spans per case, the
share of seams that continue the same passage, and provenance (any broken
citation fails the suite).

Its limits: it rewards faithful copying, not good new text. Some prompts occur
twice with different continuations, so 1.0 is out of reach. The corpus is 807
tokens, so one case moves the score by about 0.03. Use it to compare stitching
strategies on the same corpus (for example greedy against beam search, #31),
not as an absolute measure of quality.

`bun run eval/books.ts` runs the same agreement check on eight Project
Gutenberg novels (about 1.1M tokens, downloaded to `.cache/books` on first
run), plus a held-out split and long-generation repetition. It is not gated.
Preferring the longest match (#42) raised in-corpus agreement there from
0.519 to 0.952 over 2,000 cases, with held-out refusal, repetition and
throughput unchanged.

After a change that raises a score, run `bun run eval --update` and commit the
new baseline. `--verbose` prints every case; `--json` prints the scores.

## License

MIT. See [LICENSE](LICENSE).
