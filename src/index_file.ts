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
 * instead of parsing them; a memory-mapped reader can do the same. Strings
 * (store name, document ids, vocabulary) are small JSON sections, and the
 * documents' text is one UTF-8 section, kept exactly as indexed so character
 * offsets stay correct.
 */

/** Bump on any change a version-1 reader cannot read. */
export const INDEX_FORMAT_VERSION = 1;

const MAGIC = "SYZYGYIX";
const HEADER_BYTES = 32;
const ENTRY_BYTES = 24;

/** Everything a store needs to answer queries, as flat arrays. */
export interface StoreIndex {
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

export interface IndexFile {
  name: string;
  documents: { id: string; text: string }[];
  index: StoreIndex;
}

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
    ...ARRAY_SECTIONS.map(([tag, key]): [string, Uint8Array] => [
      tag,
      bytesOf(file.index[key]),
    ]),
  ];

  let offset = align(HEADER_BYTES + ENTRY_BYTES * sections.length);
  const placed = sections.map(([tag, bytes]) => {
    const at = offset;
    offset = align(offset + bytes.length);
    return { tag, bytes, at };
  });
  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  for (let i = 0; i < MAGIC.length; i++) out[i] = MAGIC.charCodeAt(i);
  view.setUint32(8, INDEX_FORMAT_VERSION, true);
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
  if (format !== INDEX_FORMAT_VERSION) {
    throw new Error(
      `index format version ${format} is not supported (this syzygy reads version ${INDEX_FORMAT_VERSION}); rebuild the index`,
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
  if (crc32(bytes.subarray(HEADER_BYTES)) !== view.getUint32(20, true)) {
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
  const int32 = (tag: string): Int32Array => {
    const s = section(tag);
    if (s.length % 4 !== 0)
      throw new Error(`index is corrupt: section ${tag} has a partial value`);
    return new Int32Array(s.buffer, s.byteOffset, s.length / 4);
  };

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
  const documents = meta.documents.map((doc, i) => {
    const docText = decoder.decode(
      text.subarray(textOffsets[i], textOffsets[i + 1]),
    );
    if (docText.length !== doc.length) {
      throw new Error(
        `index is corrupt: document ${doc.id} has the wrong length`,
      );
    }
    return { id: doc.id, text: docText };
  });

  const index = {
    vocab,
    ...Object.fromEntries(
      ARRAY_SECTIONS.map(([tag, key]) => [key, int32(tag)]),
    ),
  } as StoreIndex;
  const n = index.ids.length;
  if (
    textOffsets.length !== documents.length + 1 ||
    index.docOffsets.length !== documents.length ||
    [index.suffixArray, index.starts, index.ends, index.docOf].some(
      (a) => a.length !== n,
    )
  ) {
    throw new Error("index is corrupt: section lengths disagree");
  }
  return { name: meta.name, documents, index };
}

function align(offset: number): number {
  return Math.ceil(offset / 8) * 8;
}

function bytesOf(array: Int32Array | Float64Array): Uint8Array {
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
