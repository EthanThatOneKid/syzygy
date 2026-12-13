/**
 * Tokenization for Syzygy.
 *
 * Tokens are words (with an optional trailing contraction) or single
 * punctuation characters. Every token keeps its character offsets in the
 * source document so an emitted span can always be traced back to the exact
 * slice of text it came from.
 */
export interface Token {
    /** Normalized form used for matching: lowercased. */
    value: string;
    /** Original text as it appeared in the document. */
    text: string;
    /** Character offset of the first character in the source document. */
    start: number;
    /** Character offset one past the last character in the source document. */
    end: number;
}
/**
 * Bump whenever tokenization changes (pattern, normalization, offsets), so a
 * saved index built by the old tokenizer is rejected instead of giving
 * wrong matches or offsets.
 */
export declare const TOKENIZER_VERSION = 1;
export declare function tokenize(text: string): Token[];
/**
 * A fresh global copy of the token pattern. Set `lastIndex` to a token's
 * start and `exec` reads the same tokens `tokenize` finds from there on:
 * the pattern has no lookbehind, so where a scan starts does not change
 * what matches at a token's start.
 */
export declare function tokenPattern(): RegExp;
export declare function tokenValues(text: string): string[];
/** Join token texts back into readable prose. */
export declare function detokenize(texts: string[]): string;
/** Content words of a text, used by the relevance head. */
export declare function keywords(text: string): Set<string>;
