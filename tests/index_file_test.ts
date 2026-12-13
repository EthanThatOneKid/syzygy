import { test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, INDEX_FORMAT_VERSION, Store } from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./assert.ts";

// CRLF line endings, a surrogate pair and accented letters all shift
// character offsets, so they must survive a save and load exactly.
const DOCS = [
  {
    id: "tides.md",
    text:
      "The tide comes in over the wet sand and fills the footprints.\r\n" +
      "The tide comes in over the dark rocks and lifts the boats.\r\n\r\n" +
      "When the tide goes out, the channels narrow to ribbons of mud.",
  },
  {
    id: "garden.md",
    text:
      "In the spring 🌱 the gardener turns the soil and sows the beans. " +
      "In the summer the gardener waters the café beans before the heat.\n" +
      "The tide comes in over the garden wall when the storm is high.",
  },
];

const PROMPTS = ["The tide comes in over", "In the spring", "the gardener"];

function assertSameResults(a: Engine, b: Engine): void {
  for (const prompt of PROMPTS) {
    for (const options of [
      { maxTokens: 40 },
      { maxTokens: 40, temperature: 1, seed: 7 },
      {
        maxTokens: 40,
        contextDocuments: [{ id: "ctx", text: "The tide comes in fast." }],
      },
    ]) {
      assertEquals(b.generate(prompt, options), a.generate(prompt, options));
    }
  }
}

test("a loaded store gives the same results as a freshly built one", () => {
  const built = new Store("corpus", DOCS);
  const loaded = Store.fromBytes(built.toBytes());
  assertEquals(loaded.name, "corpus");
  assertEquals(loaded.documents, DOCS);
  assertEquals(loaded.tokenCount, built.tokenCount);
  for (const pattern of [["the", "tide"], ["🌱"], ["beans", "."], ["nope"]]) {
    assertEquals(loaded.occurrences(pattern), built.occurrences(pattern));
  }
  for (
    let position = 0;
    position < built.tokenCount + DOCS.length;
    position++
  ) {
    assertEquals(loaded.locate(position), built.locate(position));
  }
  assertSameResults(new Engine([built]), new Engine([loaded]));

  const result = new Engine([loaded]).generate("The tide comes in over");
  assert(result.spans.length > 0);
  for (const span of result.spans) {
    const doc = DOCS.find((d) => d.id === span.source.document);
    assertEquals(
      doc?.text.slice(span.source.start, span.source.end),
      span.quote,
    );
  }
});

test("save writes a file that load reads back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syzygy-index-"));
  try {
    const path = join(dir, "corpus.syz");
    const built = new Store("corpus", DOCS);
    await built.save(path);
    const loaded = await Store.load(path);
    assertSameResults(new Engine([built]), new Engine([loaded]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a store saves and loads with no documents or unaligned bytes", () => {
  assertEquals(Store.fromBytes(new Store("empty", []).toBytes()).tokenCount, 0);
  const bytes = new Store("corpus", DOCS).toBytes();
  const shifted = new Uint8Array(bytes.length + 1);
  shifted.set(bytes, 1);
  const loaded = Store.fromBytes(shifted.subarray(1));
  assertEquals(loaded.documents, DOCS);
});

function throwsWith(fn: () => unknown, text: string): void {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert(message.includes(text), `expected "${text}" in: ${message}`);
    return;
  }
  throw new Error(`expected an error containing "${text}"`);
}

test("load rejects another format or tokenizer version", () => {
  const bytes = new Store("corpus", DOCS).toBytes();
  const view = new DataView(bytes.buffer, bytes.byteOffset);

  const newerFormat = bytes.slice();
  new DataView(newerFormat.buffer).setUint32(
    8,
    view.getUint32(8, true) + 1,
    true,
  );
  throwsWith(
    () => Store.fromBytes(newerFormat),
    `index format version ${INDEX_FORMAT_VERSION + 1} is not supported`,
  );

  const otherTokenizer = bytes.slice();
  new DataView(otherTokenizer.buffer).setUint32(12, 99, true);
  throwsWith(() => Store.fromBytes(otherTokenizer), "tokenizer version 99");
});

test("load rejects a truncated, corrupt or foreign file", () => {
  const bytes = new Store("corpus", DOCS).toBytes();

  throwsWith(
    () => Store.fromBytes(bytes.subarray(0, bytes.length - 8)),
    "truncated",
  );
  throwsWith(
    () => Store.fromBytes(bytes.subarray(0, 10)),
    "shorter than the header",
  );
  throwsWith(
    () => Store.fromBytes(new Uint8Array(0)),
    "shorter than the header",
  );

  // Flip one byte at a time across the whole body: the checksum catches it.
  for (let at = 32; at < bytes.length; at += 97) {
    const corrupt = bytes.slice();
    corrupt[at] ^= 0x40;
    throwsWith(() => Store.fromBytes(corrupt), "checksum mismatch");
  }

  const foreign = bytes.slice();
  foreign[0] = "X".charCodeAt(0);
  throwsWith(() => Store.fromBytes(foreign), "not a syzygy index");
});

test("save refuses text that UTF-8 cannot store exactly", () => {
  const store = new Store("corpus", [
    { id: "bad.md", text: "a lone \ud800 surrogate" },
  ]);
  assertThrows(() => store.toBytes());
});
