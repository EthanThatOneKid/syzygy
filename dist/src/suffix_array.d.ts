/**
 * Suffix array construction by prefix doubling with counting sort.
 *
 * The suffix array is the whole trick behind an infinity-gram engine: sort
 * every suffix of the corpus once, and any context — however long — becomes a
 * contiguous range you can binary-search in O(|context| log n). No n-gram
 * count table is ever materialized, and nothing is trained.
 *
 * Input ids must be non-negative integers. Id 0 is reserved as a document
 * separator. Separators sort before every real token, and before each other
 * in order of position, so comparing two suffixes stops at the first
 * separator: suffixes that agree up to the end of their documents sort by
 * document. That keeps the order the same whether documents are indexed in
 * one store or split across shards.
 */
export declare function buildSuffixArray(ids: ArrayLike<number>): Int32Array;
