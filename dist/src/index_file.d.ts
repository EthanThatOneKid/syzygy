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
 */
/** Bump on any change an older reader cannot read. */
export declare const INDEX_FORMAT_VERSION = 2;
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
    documents: {
        id: string;
        text: string;
    }[];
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
/** Encode a store as index-file bytes. */
export declare function encodeIndex(file: IndexFile, tokenizerVersion: number): Uint8Array;
/**
 * Decode index-file bytes. Throws a clear error, rather than returning a
 * store with wrong offsets, when the file is not an index, was written by a
 * different format or tokenizer version, is truncated, or is corrupt.
 */
export declare function decodeIndex(input: Uint8Array, tokenizerVersion: number, options?: DecodeOptions): IndexFile;
/** CRC-32 (IEEE), as used by zip and PNG. */
export declare function crc32(bytes: Uint8Array): number;
