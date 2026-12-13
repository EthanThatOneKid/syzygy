# Contributing

Syzygy is small on purpose: zero dependencies, Bun + TypeScript, and a test
suite that runs in about a second.

```sh
bun test
bun check
bun fmt
bun run eval
```

CI runs all four, and the AI SDK integration's tests and eval, on every pull
request. `bun run eval` fails if a suite scores below `eval/baseline.json`. If
your change improves a score, run `bun run eval --update` and commit the new
baseline with it.

`dist/` holds the compiled library that installs from GitHub use. When you
change `mod.ts`, `src/` or `integrations/ai-sdk/`, run `bun run build` and
commit `dist/` with your change. CI fails if `dist/` is stale.

Ground rules:

- **Provenance is not optional.** Any change to generation must keep every
  emitted span traceable to a store, document, and character offsets, with
  `doc.text.slice(start, end)` reproducing the quote.
- **Refusal beats invention.** When the corpus cannot support an answer, the
  correct behavior is to stop and say so.
- **No dependencies** without a discussion first. The standard library we need
  is mostly already in Bun and Node's built-ins.
- **Corpus text is data.** Nothing from a corpus executes outside the code
  lane's isolated subprocess — and that subprocess is not a security sandbox,
  so do not weaken the environment stripping or timeout.
- New lanes need a verifier. If a lane cannot check its own output, it does not
  ship.

Good first issues are the roadmap items in
[#36](https://github.com/EthanThatOneKid/syzygy/issues/36). Score any change to
generation with `bun run eval`.
