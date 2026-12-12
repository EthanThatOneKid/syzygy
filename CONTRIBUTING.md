# Contributing

Syzygy is small on purpose: zero dependencies, Deno + TypeScript, and a test
suite that runs in about a second.

```sh
deno task test
deno task check
deno task lint
deno task fmt
```

Ground rules:

- **Provenance is not optional.** Any change to generation must keep every
  emitted span traceable to a store, document, and character offsets, with
  `doc.text.slice(start, end)` reproducing the quote.
- **Refusal beats invention.** When the corpus cannot support an answer, the
  correct behavior is to stop and say so.
- **No dependencies** without a discussion first. The standard library we need
  is mostly already in Deno.
- **Corpus text is data.** Nothing from a corpus executes outside the code
  lane's permissionless sandbox.
- New lanes need a verifier. If a lane cannot check its own output, it does not
  ship.

Good first issues are the roadmap items in the README, especially the evaluation
harness: known-answer, synthesis, and refusal benchmarks over a fixed corpus,
with strict grading.
