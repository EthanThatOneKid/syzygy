/**
 * An FM-index over a store's token ids: the Burrows-Wheeler transform in a
 * wavelet matrix, plus a sampled suffix array to recover positions.
 *
 * It answers the same two questions as a suffix array, in less space:
 *
 * - **Range.** Which suffix-array rows start with a pattern? Backward search
 *   reads the pattern right to left, one rank query per token per level.
 * - **Locate.** Which position does a row start at? Walk LF steps back to a
 *   sampled row, at most `sampleRate - 1` of them.
 *
 * The rows are exactly the suffix array's (built from it), so ranges and
 * positions equal the suffix-array backend's. Separators (id 0) sort by
 * position, so LF over a separator would be wrong; every row whose suffix
 * starts a document is sampled, so locate never steps over one, and
 * patterns never contain id 0.
 *
 * It holds no token ids in position order. A store reads forward by
 * re-tokenizing its document text from `textSamples`, the character offset
 * of every `textSampleRate`-th token.
 */
/** Default sample rates: one in 16 rows for locate, one in 16 tokens for text. */
export declare const FM_SAMPLE_RATE = 16;
export declare const FM_TEXT_SAMPLE_RATE = 16;
/** The arrays an FM-index saves and loads, all flat. */
export interface FMIndexData {
    /** Positions: tokens plus one separator per document. */
    length: number;
    /** Symbols: the store's vocabulary size, separator included. */
    sigma: number;
    /** Bits per symbol in the wavelet matrix. */
    levels: number;
    /** Every row whose position is a multiple of this is sampled. */
    sampleRate: number;
    /** `textSamples` holds every this-many-th token's character offset. */
    textSampleRate: number;
    /** Zeros at each wavelet-matrix level. */
    zeros: number[];
    /** How often each symbol occurs. */
    counts: Int32Array;
    /** The wavelet matrix: `levels` rank-ready bitvectors of `length` bits. */
    matrix: Uint32Array;
    /** Rank-ready bitvector marking sampled rows. */
    sampled: Uint32Array;
    /** Position of each sampled row, in row order. */
    samples: Int32Array;
    /** Character offset of the token at each `textSampleRate`-th position. */
    textSamples: Int32Array;
}
/** Search structure over one store's token ids; see the module comment. */
export declare class FMIndex {
    #private;
    readonly data: FMIndexData;
    constructor(data: FMIndexData);
    /**
     * Build from token ids (each document followed by separator 0), their
     * suffix array, and each token's character offset.
     */
    static build(ids: Int32Array, suffixArray: Int32Array, starts: Int32Array, sigma: number, sampleRate?: number, textSampleRate?: number): FMIndex;
    get length(): number;
    /** Rows [lo, hi) whose suffixes start with `ids`; all rows for []. */
    range(ids: number[]): [number, number];
    /**
     * Length of the longest suffix of `ids` (up to `maxLength`) that occurs.
     * `ids` may hold -1 for a token the store does not have.
     */
    longestSuffix(ids: number[], maxLength: number): number;
    /** The position whose suffix is at `row`. */
    suffixAt(row: number): number;
}
