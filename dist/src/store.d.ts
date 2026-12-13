import { type IndexFile, type ShardInfo, type StoreIndex } from "./index_file.ts";
/** A document in a store. `id` is how provenance refers to it. */
export interface SourceDocument {
    id: string;
    text: string;
}
/** One place a span came from, down to character offsets. */
export interface SpanSource {
    store: string;
    document: string;
    /** Character offset of the span in the source document. */
    start: number;
    /** Character offset one past the end of the span. */
    end: number;
}
/** A candidate continuation found in a store, before scoring. */
export interface CandidateSpan {
    /** Normalized token values of the span. */
    values: string[];
    /** Original token texts of the span. */
    texts: string[];
    /** Exact slice of the source document the span was copied from. */
    quote: string;
    source: SpanSource;
    /** How many context tokens matched to find this span. */
    matchLength: number;
    /** How many times this exact span followed a matching context. */
    occurrences: number;
}
/** How `Store.load` reads an index file. */
export interface LoadOptions {
    /**
     * Memory-map the file instead of reading it into the heap. Token arrays
     * and document text then stay in the OS page cache, shared and
     * reclaimable; document text is decoded only when read. Needs
     * `Bun.mmap`, which Bun does not support on Windows. Do not change or
     * truncate the file while it is mapped. Default false.
     */
    mmap?: boolean;
    /**
     * Check the whole file's CRC-32. Default true for a normal load and false
     * for `mmap`, where reading every byte would undo the point of mapping.
     * Header, length, version and section checks always run.
     */
    verify?: boolean;
}
/**
 * The part of a store that generation reads: `Store` and `ShardedStore`
 * both implement it, so an `Engine` can search either.
 */
export interface SpanSearch {
    readonly name: string;
    readonly documents: SourceDocument[];
    readonly tokenCount: number;
    document(id: string): SourceDocument | undefined;
    count(pattern: string[]): number;
    longestSuffixMatch(context: string[], maxLength: number): number;
    candidates(context: string[], matchLength: number, spanTokens: number, maxOccurrences?: number): CandidateSpan[];
}
/** A span read at one position, before grouping. */
export interface Span {
    values: string[];
    texts: string[];
    quote: string;
    source: SpanSource;
}
/** How a store finds a pattern's occurrences; see `StoreOptions`. */
export type Backend = "suffix-array" | "fm-index";
/** How `Store.build` and `buildShards` index documents. */
export interface StoreOptions {
    /**
     * `"suffix-array"` (default) keeps token ids, a suffix array and each
     * token's offsets: 20 bytes per token, fastest to search. `"fm-index"`
     * (experimental)
     * keeps a compressed index and re-reads tokens from the document text:
     * a much smaller index, slower to generate from. Both give identical
     * results.
     */
    backend?: Backend;
    /**
     * FM-index only: sample every this-many-th suffix-array entry and token
     * offset. Lower is faster and larger. Default 16.
     */
    sampleRate?: number;
}
/**
 * A store is a set of documents indexed by one suffix array over their
 * concatenated token ids, or an FM-index built from it (see
 * `StoreOptions`). Documents are separated by id 0, which no pattern
 * contains, so a match can never cross a document boundary.
 */
export declare class Store implements SpanSearch {
    #private;
    readonly name: string;
    readonly documents: SourceDocument[];
    readonly tokenCount: number;
    /** Set when this store is one shard of a larger corpus. */
    readonly shard?: ShardInfo;
    /** The document with this id, if the store has it. */
    document(id: string): SourceDocument | undefined;
    /**
     * Index `documents`. `index` is for `Store.load` and `Store.fromBytes`:
     * arrays already built from exactly these documents. To pick a backend,
     * use `Store.build`.
     */
    constructor(name: string, documents: SourceDocument[], index?: StoreIndex, shard?: ShardInfo);
    /** Index `documents` with the backend `options` picks. */
    static build(name: string, documents: SourceDocument[], options?: StoreOptions): Store;
    /** Which index this store searches. */
    get backend(): Backend;
    /** The store as index-file bytes; see `src/index_file.ts`. */
    toBytes(): Uint8Array;
    /**
     * A store from `toBytes` output, without re-tokenizing or re-sorting.
     * Throws if the bytes are truncated, corrupt, or from another format or
     * tokenizer version.
     */
    static fromBytes(bytes: Uint8Array, options?: {
        verify?: boolean;
        lazyText?: boolean;
    }): Store;
    /** Write the index to `path`, to `Store.load` later. */
    save(path: string): Promise<void>;
    /** Load an index written by `save`; see `LoadOptions`. */
    static load(path: string, options?: LoadOptions): Promise<Store>;
    /** Number of distinct token values, plus one for the separator. */
    get vocabSize(): number;
    /** The token values, indexed by id. Entry 0 is the separator. */
    get vocab(): readonly string[];
    /** Token ids of `pattern`, or null when a value is not in the store. */
    idsOf(pattern: string[]): number[] | null;
    /** Token id at a position; 0 is a separator, and past the end reads as one. */
    idAt(position: number): number;
    /** Token ids from `position` up to the end of its document. */
    idsFrom(position: number): Iterator<number>;
    /** The position at a rank in the suffix array. */
    suffixAt(rank: number): number;
    /** Global start positions of every occurrence of `pattern`, or []. */
    occurrences(pattern: string[]): number[];
    /**
     * The document and token index at a global position (as `occurrences`
     * returns), or null at a separator between documents.
     */
    locate(position: number): {
        document: string;
        token: number;
    } | null;
    /** Number of occurrences of `pattern`, without materializing them. */
    count(pattern: string[]): number;
    /**
     * Length of the longest suffix of `context` that occurs in this store,
     * capped at `maxLength`. Monotonic — if a suffix of length L occurs, every
     * shorter suffix occurs too — so a suffix array binary-searches the
     * length, and an FM-index extends its backward search token by token.
     */
    longestSuffixMatch(context: string[], maxLength: number): number;
    /**
     * Candidate continuations after the last `matchLength` tokens of
     * `context`. Each occurrence contributes the span that followed it, up to
     * `spanTokens` tokens and stopping after a sentence boundary. Identical
     * spans are grouped and counted.
     */
    candidates(context: string[], matchLength: number, spanTokens: number, maxOccurrences?: number): CandidateSpan[];
    /**
     * The span after an occurrence of a `matchLength`-token pattern at
     * `position`: up to `spanTokens` tokens, stopping after a sentence
     * boundary or at the document end. Null when the pattern ends its
     * document.
     */
    spanAt(position: number, matchLength: number, spanTokens: number): Span | null;
    /** Suffix-array range [lo, hi) of suffixes starting with `patternIds`. */
    rangeOfIds(patternIds: number[]): [number, number];
}
/**
 * Ranks [lo, hi) of a suffix-array range, evenly sampled down to at most
 * `maxOccurrences`.
 */
export declare function sampleRanks(lo: number, hi: number, maxOccurrences: number): number[];
/** Group spans by token values, counting repeats; first seen cites. */
export declare function groupSpans(spans: Iterable<Span | null>, matchLength: number): CandidateSpan[];
/** Read and decode an index file; see `LoadOptions`. */
export declare function readIndex(path: string, options?: LoadOptions): Promise<IndexFile>;
/**
 * Tokenize, assign ids, and sort: the work `Store.load` skips. Ids continue
 * from `vocab` (which is not changed), so shards built in turn share ids.
 * With `backend: "fm-index"`, the suffix array becomes an FM-index and the
 * per-token arrays are dropped.
 */
export declare function buildIndex(documents: SourceDocument[], baseVocab?: readonly string[], options?: StoreOptions): StoreIndex;
