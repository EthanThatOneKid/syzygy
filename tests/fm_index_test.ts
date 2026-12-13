import { test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildShards,
  Engine,
  type GenerateOptions,
  INDEX_FORMAT_VERSION,
  ShardedStore,
  type SourceDocument,
  Store,
  tokenValues,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./assert.ts";

const MMAP = process.platform !== "win32";

/**
 * Repetitive text with duplicate documents (suffixes tie up to a document
 * end), an empty document, CRLF, a surrogate pair, accents, contractions,
 * and a vocabulary that is not a power of two.
 */
function corpus(): SourceDocument[] {
  let seed = 11;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const words = [
    "the",
    "tide",
    "comes",
    "in",
    "over",
    "sand",
    "isn't",
    "boats",
    "café",
    "🌱",
    "storm",
    ...Array.from({ length: 290 }, (_, i) => `w${i}`),
  ];
  // Common words much more often, so short patterns pass 400 occurrences.
  const word = () => words[Math.floor(random() ** 3 * words.length)];
  const docs: SourceDocument[] = [{ id: "empty.md", text: "" }];
  for (let d = 0; d < 120; d++) {
    const sentences: string[] = [];
    const count = 1 + Math.floor(random() * 8);
    for (let s = 0; s < count; s++) {
      const length = 2 + Math.floor(random() * 12);
      const end = ".!?,"[Math.floor(random() * 4)];
      sentences.push(
        `The tide ${Array.from({ length }, word).join(" ")}${end}`,
      );
    }
    docs.push({
      id: `doc-${d}.md`,
      text: sentences.join(d % 3 === 0 ? "\r\n" : "  "),
    });
    if (d % 9 === 0) docs.push({ id: `copy-${d}.md`, text: docs[d + 1].text });
  }
  return docs;
}

const DOCS = corpus();
const PROMPTS = ["The tide comes in", "the storm isn't", "café 🌱", "w3 w1"];
const OPTIONS: GenerateOptions[] = [
  { maxTokens: 80 },
  { maxTokens: 80, temperature: 1, seed: 7 },
  {
    maxTokens: 40,
    contextDocuments: [{ id: "ctx", text: "The tide comes in fast." }],
  },
];

/** Every query a span decoder makes gives the same answer from `b`. */
function assertSame(a: Store | ShardedStore, b: Store | ShardedStore): void {
  assertEquals(b.tokenCount, a.tokenCount);
  assertEquals(b.documents, a.documents);
  const patterns = [
    ["the", "tide"],
    ["the"],
    ["."],
    ["w0"],
    ["w0", "w1"],
    ["🌱"],
    ["isn't"],
    ["nope"],
  ];
  for (const pattern of patterns) {
    assertEquals(b.count(pattern), a.count(pattern));
    assertEquals(b.occurrences(pattern), a.occurrences(pattern));
    for (const length of [1, pattern.length]) {
      for (const max of [400, 5]) {
        assertEquals(
          b.candidates(pattern, length, 12, max),
          a.candidates(pattern, length, 12, max),
        );
      }
    }
  }
  const values = DOCS.flatMap((doc) => tokenValues(doc.text));
  for (let end = 1; end < values.length; end += 37) {
    const context = [...values.slice(Math.max(0, end - 30), end), "the"];
    for (const max of [3, 24]) {
      assertEquals(
        b.longestSuffixMatch(context, max),
        a.longestSuffixMatch(context, max),
      );
    }
  }
  const positions = a.tokenCount + a.documents.length;
  for (let position = -1; position <= positions; position++) {
    assertEquals(b.locate(position), a.locate(position));
  }
  for (const prompt of PROMPTS) {
    for (const options of OPTIONS) {
      assertEquals(
        new Engine([b]).generate(prompt, options),
        new Engine([a]).generate(prompt, options),
      );
    }
  }
}

test("an FM-index store gives the same results as a suffix array", () => {
  const array = new Store("corpus", DOCS);
  assert(array.count(["the"]) > 400);
  assertEquals(array.backend, "suffix-array");
  for (const sampleRate of [1, 3, 16, 64]) {
    const fm = Store.build("corpus", DOCS, { backend: "fm-index", sampleRate });
    assertEquals(fm.backend, "fm-index");
    assertSame(array, fm);
    const positions = array.tokenCount + DOCS.length;
    for (let rank = 0; rank < positions; rank++) {
      assertEquals(fm.suffixAt(rank), array.suffixAt(rank));
    }
    for (let position = 0; position <= positions; position++) {
      assertEquals(fm.idAt(position), array.idAt(position));
    }
  }
});

test("saved, loaded and mapped FM-index stores agree", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syzygy-fm-"));
  try {
    const array = new Store("corpus", DOCS);
    const fm = Store.build("corpus", DOCS, { backend: "fm-index" });
    const bytes = fm.toBytes();
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    assertEquals(view.getUint32(8, true), INDEX_FORMAT_VERSION);
    // A suffix-array store is still version 2, which older readers read.
    const arrayBytes = array.toBytes();
    assertEquals(new DataView(arrayBytes.buffer).getUint32(8, true), 2);
    // Most of a file is the documents' text; the index is a small share.
    assert(bytes.length * 2 < arrayBytes.length);

    assertSame(array, Store.fromBytes(bytes));
    // Saving a loaded store writes the same bytes.
    assertEquals(Store.fromBytes(bytes).toBytes(), bytes);
    const path = join(dir, "corpus.syz");
    await fm.save(path);
    const loaded = await Store.load(path);
    assertEquals(loaded.backend, "fm-index");
    assertSame(array, loaded);
    if (MMAP) assertSame(array, await Store.load(path, { mmap: true }));

    for (let at = 32; at < bytes.length; at += 89) {
      const corrupt = bytes.slice();
      corrupt[at] ^= 0x40;
      assertThrows(() => Store.fromBytes(corrupt));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sharded FM-index stores agree with sharded suffix arrays", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syzygy-fm-shards-"));
  try {
    const single = new Store("corpus", DOCS);
    for (const shardTokens of [1, 300, 2000, 1e6]) {
      const arrays = new ShardedStore(buildShards("corpus", DOCS, shardTokens));
      const fms = new ShardedStore(
        buildShards("corpus", DOCS, shardTokens, { backend: "fm-index" }),
      );
      // Above 400 occurrences shards sample their share, the same way for
      // both backends; a single store is the reference below that.
      assertSame(arrays, fms);
      if (fms.shards.length === 1) assertSame(single, fms);
    }
    const fms = new ShardedStore(
      buildShards("corpus", DOCS, 300, { backend: "fm-index" }),
    );
    const paths = await fms.save(dir);
    const arrays = new ShardedStore(buildShards("corpus", DOCS, 300));
    assertSame(arrays, await ShardedStore.load(paths.reverse()));
    if (MMAP)
      assertSame(arrays, await ShardedStore.load(paths, { mmap: true }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("FM-index edge cases: no documents, empty ones, one token", () => {
  for (const docs of [
    [],
    [{ id: "e", text: "" }],
    [{ id: "a", text: "word" }],
    [
      { id: "a", text: "" },
      { id: "b", text: "a a a a" },
      { id: "c", text: "" },
    ],
  ]) {
    const array = new Store("s", docs);
    const fm = Store.build("s", docs, { backend: "fm-index" });
    for (const store of [fm, Store.fromBytes(fm.toBytes())]) {
      assertEquals(store.tokenCount, array.tokenCount);
      for (const pattern of [["a"], ["a", "a"], ["word"], ["x"]]) {
        assertEquals(store.occurrences(pattern), array.occurrences(pattern));
        assertEquals(
          store.candidates(pattern, pattern.length, 4),
          array.candidates(pattern, pattern.length, 4),
        );
      }
      assertEquals(
        store.longestSuffixMatch(["a", "a", "a", "a", "a"], 9),
        array.longestSuffixMatch(["a", "a", "a", "a", "a"], 9),
      );
    }
  }
  assertThrows(() =>
    Store.build("s", DOCS, { backend: "fm-index", sampleRate: 0 }),
  );
  assertThrows(() =>
    Store.build("s", DOCS, { backend: "other" as "fm-index" }),
  );
});
