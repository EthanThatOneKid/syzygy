/**
 * The on-disk index format: one store per file, so a corpus can be built
 * once and loaded later without re-tokenizing or re-sorting.
 *
 * Layout (little-endian):
 *
 *   header   32 bytes
 *     0  magic "SYZYGYIX"
 *     8  u32 format version
 *    12  u32 tokenizer version
 *    16  u32 section count
 *    20  u32 CRC-32 of every byte after the header
 *    24  u64 file length in bytes
 *   table    24 bytes per section: u32 tag, u32 reserved, u64 offset,
 *            u64 byte length
 *   sections each starts on an 8-byte boundary
 *
 * Token arrays are raw Int32 sections, so a loaded store views them in place
 * instead of parsing them, and a memory-mapped one reads them straight from
 * the page cache. Strings (store name, document ids, vocabulary) are small
 * JSON sections, and the documents' text is one UTF-8 section, kept exactly
 * as indexed so character offsets stay correct. A shard of a larger corpus
 * also has a SHRD section: its place in the corpus.
 *
 * Version 2 changed the suffix order (separators sort by position) and added
 * SHRD.
 *
 * Version 3 is a store with the FM-index backend: FMIX (sizes and sample
 * rates, JSON), FMCT (symbol counts), FMWM (wavelet matrix), FMSB (sampled
 * rows), FMSA (sampled positions) and FMTS (sampled token offsets) instead
 * of IDS, SUFA, STRT, ENDS and DOCS. A suffix-array store is still written
 * as version 2, byte for byte as before, so older readers keep reading it,
 * and they reject an FM-index file by its version instead of calling it
 * corrupt.
 */

import type { FMIndexData } from "./fm_index.ts";

/** Bump on any change an older reader cannot read. */
export const INDEX_FORMAT_VERSION = 3;

/** Versions this reader reads: 2 for suffix arrays, 3 for FM-indexes. */
const SUFFIX_ARRAY_VERSION = 2;

const MAGIC = "SYZYGYIX";
const HEADER_BYTES = 32;
const ENTRY_BYTES = 24;

/** Everything a suffix-array store needs to answer queries, as flat arrays. */
export interface SuffixArrayIndex {
  backend?: "suffix-array";
  /** Token value of each id; entry 0 is the document separator. */
  vocab: string[];
  /** Token ids of every document, each followed by separator id 0. */
  ids: Int32Array;
  /** Suffix array over `ids`. */
  suffixArray: Int32Array;
  /** Character offset where each token starts in its document. */
  starts: Int32Array;
  /** Character offset one past where each token ends. */
  ends: Int32Array;
  /** Document index of each token, or -1 at a separator. */
  docOf: Int32Array;
  /** Global index of each document's first token. */
  docOffsets: Int32Array;
}

/** Everything an FM-index store needs; see `src/fm_index.ts`. */
export interface FMStoreIndex {
  backend: "fm-index";
  /** Token value of each id; entry 0 is the document separator. */
  vocab: string[];
  /** Global index of each document's first token. */
  docOffsets: Int32Array;
  fm: FMIndexData;
}

/** A saved store's index, for either backend. */
export type StoreIndex = SuffixArrayIndex | FMStoreIndex;

/** Where a shard sits in its corpus. */
export interface ShardInfo {
  /** 0-based shard number. */
  shard: number;
  /** Number of shards in the corpus. */
  shards: number;
  /** Corpus-wide index of the shard's first document. */
  firstDocument: number;
}

export interface IndexFile {
  name: string;
  documents: { id: string; text: string }[];
  index: StoreIndex;
  shard?: ShardInfo;
}

export interface DecodeOptions {
  /**
   * Check the CRC-32 of the whole file. Default true. Reading every byte
   * defeats a memory-mapped load, so `Store.load` with `mmap` skips it
   * unless asked; the header, length and section checks still run.
   */
  verify?: boolean;
  /**
   * Decode each document's text when it is first read, and keep only the
   * most recent few, instead of decoding every document up front. For
   * memory-mapped loads.
   */
  lazyText?: boolean;
}

const FM_ARRAYS = [
  ["FMCT", "counts", Int32Array],
  ["FMWM", "matrix", Uint32Array],
  ["FMSB", "sampled", Uint32Array],
  ["FMSA", "samples", Int32Array],
  ["FMTS", "textSamples", Int32Array],
] as const;

const ARRAY_SECTIONS = [
  ["IDS ", "ids"],
  ["SUFA", "suffixArray"],
  ["STRT", "starts"],
  ["ENDS", "ends"],
  ["DOCS", "docOf"],
  ["DOFF", "docOffsets"],
] as const;

/** Encode a store as index-file bytes. */
export function encodeIndex(
  file: IndexFile,
  tokenizerVersion: number,
): Uint8Array {
  assertLittleEndian();
  const encoder = new TextEncoder();
  const texts: Uint8Array[] = [];
  const textOffsets = new Float64Array(file.documents.length + 1);
  let textBytes = 0;
  file.documents.forEach((doc, i) => {
    if (!doc.text.isWellFormed()) {
      throw new Error(
        `cannot save document ${doc.id}: its text has unpaired surrogates, which UTF-8 cannot store exactly`,
      );
    }
    const bytes = encoder.encode(doc.text);
    texts.push(bytes);
    textOffsets[i] = textBytes;
    textBytes += bytes.length;
  });
  textOffsets[file.documents.length] = textBytes;

  const meta = {
    name: file.name,
    documents: file.documents.map((doc) => ({
      id: doc.id,
      length: doc.text.length,
    })),
  };
  const sections: [string, Uint8Array][] = [
    ["META", encoder.encode(JSON.stringify(meta))],
    ["VOCB", encoder.encode(JSON.stringify(file.index.vocab))],
    ["TXOF", bytesOf(textOffsets)],
    ["TEXT", concat(texts, textBytes)],
    ...(file.shard
      ? [
          ["SHRD", encoder.encode(JSON.stringify(file.shard))] as [
            string,
            Uint8Array,
          ],
        ]
      : []),
    ...indexSections(file.index),
  ];
  const version =
    "fm" in file.index ? INDEX_FORMAT_VERSION : SUFFIX_ARRAY_VERSION;

  let offset = align(HEADER_BYTES + ENTRY_BYTES * sections.length);
  const placed = sections.map(([tag, bytes]) => {
    const at = offset;
    offset = align(offset + bytes.length);
    return { tag, bytes, at };
  });
  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  for (let i = 0; i < MAGIC.length; i++) out[i] = MAGIC.charCodeAt(i);
  view.setUint32(8, version, true);
  view.setUint32(12, tokenizerVersion, true);
  view.setUint32(16, sections.length, true);
  view.setBigUint64(24, BigInt(out.length), true);
  placed.forEach(({ tag, bytes, at }, i) => {
    const entry = HEADER_BYTES + ENTRY_BYTES * i;
    view.setUint32(entry, tagNumber(tag), true);
    view.setBigUint64(entry + 8, BigInt(at), true);
    view.setBigUint64(entry + 16, BigInt(bytes.length), true);
    out.set(bytes, at);
  });
  view.setUint32(20, crc32(out.subarray(HEADER_BYTES)), true);
  return out;
}

/**
 * Decode index-file bytes. Throws a clear error, rather than returning a
 * store with wrong offsets, when the file is not an index, was written by a
 * different format or tokenizer version, is truncated, or is corrupt.
 */
export function decodeIndex(
  input: Uint8Array,
  tokenizerVersion: number,
  options: DecodeOptions = {},
): IndexFile {
  assertLittleEndian();
  // Typed-array views need aligned offsets; copy only if the bytes are not.
  const bytes = input.byteOffset % 8 === 0 ? input : input.slice();
  if (bytes.length < HEADER_BYTES) {
    throw new Error(
      `not a syzygy index: ${bytes.length} bytes is shorter than the header`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let magic = "";
  for (let i = 0; i < MAGIC.length; i++) magic += String.fromCharCode(bytes[i]);
  if (magic !== MAGIC) throw new Error("not a syzygy index: bad magic bytes");

  const format = view.getUint32(8, true);
  if (format !== INDEX_FORMAT_VERSION && format !== SUFFIX_ARRAY_VERSION) {
    throw new Error(
      `index format version ${format} is not supported (this syzygy reads versions ${SUFFIX_ARRAY_VERSION} and ${INDEX_FORMAT_VERSION}); rebuild the index`,
    );
  }
  const tokenizer = view.getUint32(12, true);
  if (tokenizer !== tokenizerVersion) {
    throw new Error(
      `index was built with tokenizer version ${tokenizer}, but this syzygy uses version ${tokenizerVersion}; rebuild the index`,
    );
  }
  const length = Number(view.getBigUint64(24, true));
  if (bytes.length !== length) {
    throw new Error(
      `index is ${bytes.length < length ? "truncated" : "too long"}: expected ${length} bytes, got ${bytes.length}`,
    );
  }
  if (
    options.verify !== false &&
    crc32(bytes.subarray(HEADER_BYTES)) !== view.getUint32(20, true)
  ) {
    throw new Error("index is corrupt: checksum mismatch");
  }

  const count = view.getUint32(16, true);
  const sections = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const entry = HEADER_BYTES + ENTRY_BYTES * i;
    const tag = tagString(view.getUint32(entry, true));
    const at = Number(view.getBigUint64(entry + 8, true));
    const size = Number(view.getBigUint64(entry + 16, true));
    if (at % 8 !== 0 || at + size > length) {
      throw new Error(`index is corrupt: section ${tag} is out of bounds`);
    }
    sections.set(tag, bytes.subarray(at, at + size));
  }
  const section = (tag: string): Uint8Array => {
    const found = sections.get(tag);
    if (!found) throw new Error(`index is corrupt: missing section ${tag}`);
    return found;
  };
  const words = <T>(
    tag: string,
    Type: new (buffer: ArrayBufferLike, offset: number, length: number) => T,
  ): T => {
    const s = section(tag);
    if (s.length % 4 !== 0)
      throw new Error(`index is corrupt: section ${tag} has a partial value`);
    return new Type(s.buffer, s.byteOffset, s.length / 4);
  };
  const int32 = (tag: string): Int32Array => words(tag, Int32Array);

  const decoder = new TextDecoder();
  const meta = JSON.parse(decoder.decode(section("META"))) as {
    name: string;
    documents: { id: string; length: number }[];
  };
  const vocab = JSON.parse(decoder.decode(section("VOCB"))) as string[];
  const offsetBytes = section("TXOF");
  const textOffsets = new Float64Array(
    offsetBytes.buffer,
    offsetBytes.byteOffset,
    offsetBytes.length / 8,
  );
  const text = section("TEXT");
  if (textOffsets.length !== meta.documents.length + 1) {
    throw new Error("index is corrupt: section lengths disagree");
  }
  for (let i = 0; i < meta.documents.length; i++) {
    const from = textOffsets[i];
    const to = textOffsets[i + 1];
    if (!(from >= 0 && from <= to && to <= text.length)) {
      throw new Error(
        `index is corrupt: document ${meta.documents[i].id} is out of bounds`,
      );
    }
  }
  const decodeText = (i: number): string => {
    const doc = meta.documents[i];
    const docText = decoder.decode(
      text.subarray(textOffsets[i], textOffsets[i + 1]),
    );
    if (docText.length !== doc.length) {
      throw new Error(
        `index is corrupt: document ${doc.id} has the wrong length`,
      );
    }
    return docText;
  };
  const documents = options.lazyText
    ? lazyDocuments(meta.documents, decodeText)
    : meta.documents.map((doc, i) => ({ id: doc.id, text: decodeText(i) }));
  const shard = sections.has("SHRD")
    ? (JSON.parse(decoder.decode(section("SHRD"))) as ShardInfo)
    : undefined;

  if (format === INDEX_FORMAT_VERSION) {
    const fm = {
      ...JSON.parse(decoder.decode(section("FMIX"))),
      ...Object.fromEntries(
        FM_ARRAYS.map(([tag, key, Type]) => [
          key,
          words<Int32Array | Uint32Array>(tag, Type),
        ]),
      ),
    } as FMIndexData;
    const docOffsets = int32("DOFF");
    if (docOffsets.length !== documents.length) {
      throw new Error("index is corrupt: section lengths disagree");
    }
    return {
      name: meta.name,
      documents,
      index: { backend: "fm-index", vocab, docOffsets, fm },
      shard,
    };
  }
  const index = {
    vocab,
    ...Object.fromEntries(
      ARRAY_SECTIONS.map(([tag, key]) => [key, int32(tag)]),
    ),
  } as SuffixArrayIndex;
  const n = index.ids.length;
  if (
    index.docOffsets.length !== documents.length ||
    [index.suffixArray, index.starts, index.ends, index.docOf].some(
      (a) => a.length !== n,
    )
  ) {
    throw new Error("index is corrupt: section lengths disagree");
  }
  return { name: meta.name, documents, index, shard };
}

/** The tagged sections that hold a store's index arrays. */
function indexSections(index: StoreIndex): [string, Uint8Array][] {
  if (!("fm" in index)) {
    return ARRAY_SECTIONS.map(([tag, key]) => [tag, bytesOf(index[key])]);
  }
  const { fm } = index;
  const sizes = {
    length: fm.length,
    sigma: fm.sigma,
    levels: fm.levels,
    sampleRate: fm.sampleRate,
    textSampleRate: fm.textSampleRate,
    zeros: fm.zeros,
  };
  return [
    ["FMIX", new TextEncoder().encode(JSON.stringify(sizes))],
    ...FM_ARRAYS.map(([tag, key]): [string, Uint8Array] => [
      tag,
      bytesOf(fm[key]),
    ]),
    ["DOFF", bytesOf(index.docOffsets)],
  ];
}

/** How many decoded documents a lazily decoded index keeps. */
const LAZY_TEXT_CACHE = 256;

/**
 * Documents whose `text` is decoded on first read. The most recently read
 * texts are cached, so a generation step that cites one document many times
 * decodes it once, while the heap holds only a bounded number of them.
 */
function lazyDocuments(
  meta: { id: string }[],
  decodeText: (i: number) => string,
): { id: string; text: string }[] {
  const cache = new Map<number, string>();
  const read = (i: number): string => {
    let text = cache.get(i);
    if (text !== undefined) {
      cache.delete(i);
    } else {
      text = decodeText(i);
      if (cache.size >= LAZY_TEXT_CACHE) {
        cache.delete(cache.keys().next().value as number);
      }
    }
    cache.set(i, text);
    return text;
  };
  return meta.map((doc, i) => {
    const out = { id: doc.id } as { id: string; text: string };
    Object.defineProperty(out, "text", {
      enumerable: true,
      get: () => read(i),
    });
    return out;
  });
}

function align(offset: number): number {
  return Math.ceil(offset / 8) * 8;
}

function bytesOf(array: Int32Array | Uint32Array | Float64Array): Uint8Array {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

function concat(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function tagNumber(tag: string): number {
  let n = 0;
  for (let i = 3; i >= 0; i--) n = (n << 8) | tag.charCodeAt(i);
  return n >>> 0;
}

function tagString(n: number): string {
  let s = "";
  for (let i = 0; i < 4; i++) s += String.fromCharCode((n >>> (8 * i)) & 0xff);
  return s;
}

function assertLittleEndian(): void {
  if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) {
    throw new Error("syzygy index files need a little-endian platform");
  }
}

let crcTable: Int32Array | undefined;

/** CRC-32 (IEEE), as used by zip and PNG. */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c;
    }
  }
  const table = crcTable;
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}
