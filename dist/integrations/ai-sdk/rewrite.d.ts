/**
 * A small, general rewrite engine for reading tool arguments out of a request.
 *
 * - `lex` splits a request into pieces. Every piece keeps the [start, end)
 *   characters of the request it came from.
 * - A `Rule` replaces a run of pieces with one canonical piece ("two thirds"
 *   becomes "2/3"). The new piece spans all the pieces it replaced, so
 *   positions always lead back to the original words.
 * - A `RuleSet` groups rules by purpose (number words, operator words, ...).
 *   Rule sets run in order, so a later set sees what earlier sets produced.
 * - A `Reader` is a purpose: rule sets, an `accept` check on canonical text,
 *   and an optional `guard` that rejects a span its neighbors show is partial.
 *   `read` returns the longest accepted span.
 *
 * Adding a purpose (dates, money, ...) means writing rule sets and a reader,
 * then passing `readerParser(...)` as a tool parser. The router is unchanged.
 */
import type { ToolParser } from "./router.ts";
export type Piece = {
    text: string;
    start: number;
    end: number;
};
/** What a rule does at a position: replace `length` pieces with `text`. */
export type Rewrite = {
    length: number;
    text: string;
};
export type Rule = {
    name: string;
    apply: (pieces: Piece[], i: number) => Rewrite | null;
};
export type RuleSet = {
    purpose: string;
    rules: Rule[];
};
export type Reader<T = string> = {
    purpose: string;
    ruleSets: RuleSet[];
    /** The value for a canonical text, or null when it isn't one. */
    accept: (text: string) => T | null;
    /** False when the span [i, j] of `pieces` is only part of what was meant. */
    guard?: (pieces: Piece[], i: number, j: number) => boolean;
    /** Which pieces a span may start and end at. Prunes the search. */
    edge?: (piece: Piece, side: "start" | "end") => boolean;
    /** The longest span tried, in pieces (default 64): keeps long requests fast. */
    maxPieces?: number;
};
export type Reading<T> = {
    value: T;
    canonical: string;
    start: number;
    end: number;
    text: string;
};
export declare function lex(request: string): Piece[];
/** Apply rule sets in order. Each set runs left to right until nothing changes. */
export declare function rewrite(pieces: Piece[], ruleSets: RuleSet[]): Piece[];
export declare function render(pieces: Piece[], i?: number, j?: number): string;
/** The longest span of the request that the reader accepts, after rewriting. */
export declare function read<T>(request: string, reader: Reader<T>): Reading<T> | null;
/** A tool parser that fills one argument with a reader's canonical text. */
export declare function readerParser(argument: string, reader: Reader<unknown>): ToolParser;
export declare const word: (p: Piece | undefined) => string;
/** A fixed phrase, matched case-insensitively, rewritten to `text`. */
export declare function phrase(words: string, text: string): Rule;
/**
 * A pattern of slots. A string slot is a literal word; a function slot
 * captures a piece when it returns true. `build` gets the captured texts.
 */
export declare function pattern(name: string, slots: (string | ((p: Piece) => boolean))[], build: (captured: string[]) => string | null): Rule;
