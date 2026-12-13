import { test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildShards,
  Engine,
  type GenerateOptions,
  ShardedStore,
  type SourceDocument,
  Store,
} from "../mod.ts";
import { assert, assertEquals } from "./assert.ts";

const MMAP = process.platform !== "win32";

/**
 * A small corpus with a lot of repetition: shared phrases across documents,
 * exact duplicate documents (so suffixes tie up to a document end), CRLF, a
 * surrogate pair and accents.
 */
function corpus(): SourceDocument[] {
  let seed = 3;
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
    "and",
    "boats",
    "lift",
    "gardener",
    "sows",
    "beans",
    "café",
    "🌱",
    "storm",
    "wall",
    "high",
  ];
  const docs: SourceDocument[] = [];
  for (let d = 0; d < 40; d++) {
    const sentences: string[] = [];
    const count = 1 + Math.floor(random() * 6);
    for (let s = 0; s < count; s++) {
      const length = 3 + Math.floor(random() * 8);
      const sentence = Array.from(
        { length },
        () => words[Math.floor(random() * words.length)],
      );
      sentences.push(`The tide ${sentence.join(" ")}.`);
    }
    docs.push({
      id: `doc-${d}.md`,
      text: sentences.join(d % 3 === 0 ? "\r\n" : " "),
    });
    if (d % 7 === 0) docs.push({ id: `copy-${d}.md`, text: docs[d].text });
  }
  return docs;
}

const DOCS = corpus();
const PROMPTS = ["The tide comes in", "the gardener sows", "café 🌱", "storm"];
const OPTIONS: GenerateOptions[] = [
  { maxTokens: 60 },
  { maxTokens: 60, temperature: 1, seed: 7 },
  {
    maxTokens: 40,
    contextDocuments: [{ id: "ctx", text: "The tide comes in fast." }],
  },
];

function assertSameStore(a: Store, b: Store | ShardedStore): void {
  assertEquals(b.name, a.name);
  assertEquals(b.tokenCount, a.tokenCount);
  assertEquals(b.documents, a.documents);
  const patterns = [
    ["the", "tide"],
    ["the"],
    ["."],
    ["sand", "and"],
    ["🌱"],
    ["nope"],
  ];
  for (const pattern of patterns) {
    assertEquals(b.count(pattern), a.count(pattern));
    assertEquals(b.occurrences(pattern), a.occurrences(pattern));
    for (const length of [1, pattern.length]) {
      for (const max of [400, 5]) {
        if (a.count(pattern.slice(-length)) > max) continue;
        assertEquals(
          b.candidates(pattern, length, 8, max),
          a.candidates(pattern, length, 8, max),
        );
      }
    }
  }
  const positions = a.tokenCount + a.documents.length;
  for (let position = 0; position < positions; position += 7) {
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

test("a sharded store gives the same results as one store", () => {
  const single = new Store("corpus", DOCS);
  // From one document per shard up to everything in one shard.
  for (const shardTokens of [1, 40, 150, 400, 1e6]) {
    const shards = buildShards("corpus", DOCS, shardTokens);
    if (shardTokens === 1) assertEquals(shards.length, DOCS.length);
    if (shardTokens === 1e6) assertEquals(shards.length, 1);
    assertSameStore(single, new ShardedStore(shards));
  }
});

test("built, loaded, mapped and sharded stores all agree", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syzygy-shards-"));
  try {
    const single = new Store("corpus", DOCS);
    const path = join(dir, "corpus.syz");
    await single.save(path);
    assertSameStore(single, await Store.load(path));

    const sharded = new ShardedStore(buildShards("corpus", DOCS, 150));
    assert(sharded.shards.length > 2);
    const paths = await sharded.save(dir);
    // Order on the command line does not matter: shards know their place.
    const loaded = await ShardedStore.load([...paths].reverse());
    assertSameStore(single, loaded);
    // Loaded shards share one vocabulary array instead of a copy each.
    assert(loaded.shards.every((s) => s.vocab === loaded.shards[0].vocab));

    if (MMAP) {
      assertSameStore(single, await Store.load(path, { mmap: true }));
      assertSameStore(single, await ShardedStore.load(paths, { mmap: true }));
      assertSameStore(
        single,
        await Store.load(path, { mmap: true, verify: true }),
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shards must all come from one build, in order", async () => {
  const shards = buildShards("corpus", DOCS, 150);
  const fails = (fn: () => unknown, text: string) => {
    try {
      fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      assert(message.includes(text), `expected "${text}" in: ${message}`);
      return;
    }
    throw new Error(`expected an error containing "${text}"`);
  };
  fails(() => new ShardedStore(shards.slice(1)), "pass every shard");
  fails(() => new ShardedStore([shards[1], shards[0]]), "pass every shard");
  fails(() => new ShardedStore(shards.slice(0, -1)), "pass every shard");
  fails(() => new ShardedStore([]), "at least one shard");

  // Same shape, different build: ids disagree.
  const other = buildShards(
    "corpus",
    DOCS.map((doc) => ({ ...doc, text: doc.text.replace(/tide/g, "moon") })),
    150,
  );
  fails(
    () => new ShardedStore([shards[0], ...other.slice(1)]),
    "disagree on token ids",
  );
});

test("a document longer than the shard size gets a shard of its own", () => {
  const docs = [
    { id: "a", text: "one two three" },
    { id: "b", text: "a much longer document than the shard size allows" },
    { id: "c", text: "four five" },
  ];
  const shards = buildShards("corpus", docs, 5);
  assertEquals(
    shards.map((s) => s.documents.map((d) => d.id)),
    [["a"], ["b"], ["c"]],
  );
  assertSameStore(new Store("corpus", docs), new ShardedStore(shards));
});

test("above maxOccurrences each shard samples its share", () => {
  const single = new Store("corpus", DOCS);
  const sharded = new ShardedStore(buildShards("corpus", DOCS, 150));
  const total = single.count(["the", "tide"]);
  assert(total > 20);
  for (const max of [1, 7, 20]) {
    const spans = sharded.candidates(["the", "tide"], 2, 3, max);
    const sampled = spans.reduce((sum, c) => sum + c.occurrences, 0);
    const reference = single.candidates(["the", "tide"], 2, 3, max);
    // Same number of occurrences read, though not necessarily the same ones.
    assertEquals(
      sampled,
      reference.reduce((sum, c) => sum + c.occurrences, 0),
    );
    for (const span of spans) {
      const doc = sharded.document(span.source.document);
      assertEquals(
        doc?.text.slice(span.source.start, span.source.end),
        span.quote,
      );
    }
  }
});

test("mmap on a truncated or corrupt file fails clearly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syzygy-mmap-"));
  try {
    const bytes = new Store("corpus", DOCS).toBytes();
    const truncated = join(dir, "truncated.syz");
    await writeFile(truncated, bytes.subarray(0, bytes.length - 64));
    const corrupt = join(dir, "corrupt.syz");
    const flipped = bytes.slice();
    flipped[bytes.length - 100] ^= 0x40;
    await writeFile(corrupt, flipped);
    const empty = join(dir, "empty.syz");
    await writeFile(empty, new Uint8Array(0));

    const rejects = async (fn: () => Promise<unknown>, text: string) => {
      try {
        await fn();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        assert(message.includes(text), `expected "${text}" in: ${message}`);
        return;
      }
      throw new Error(`expected an error containing "${text}"`);
    };
    if (!MMAP) {
      await rejects(
        () => Store.load(truncated, { mmap: true }),
        "not available on Windows",
      );
      return;
    }
    await rejects(() => Store.load(truncated, { mmap: true }), "truncated");
    await rejects(
      () => ShardedStore.load([truncated], { mmap: true }),
      "truncated",
    );
    await rejects(() => Store.load(empty, { mmap: true }), "cannot memory-map");
    await rejects(
      () => Store.load(join(dir, "missing.syz"), { mmap: true }),
      "cannot memory-map",
    );
    // The checksum is skipped by default with mmap; ask for it to catch this.
    await rejects(
      () => Store.load(corrupt, { mmap: true, verify: true }),
      "checksum mismatch",
    );
    await rejects(() => Store.load(corrupt), "checksum mismatch");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
