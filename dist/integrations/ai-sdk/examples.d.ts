/**
 * Routing by example requests (#12): syzygy's own longest-match method,
 * applied to choosing a tool.
 *
 * A tool lists requests it answers, with blanks for its arguments:
 * `providerOptions: { syzygy: { examples: ["convert {amount} {from} to {to}"] } }`.
 * Every example is indexed in one store, with the blanks replaced by a
 * placeholder token so that no match runs across a blank. The example sharing
 * the longest run of words with the request wins, and the call cites it.
 * Arguments come from aligning the request with that example: the text under
 * each blank is that argument, typed and validated like any other.
 */
import type { LanguageModelV4FunctionTool } from "@ai-sdk/provider";
import { Store } from "../../mod.ts";
/** Stands in for a blank in the store; never typed in a request. */
export declare const BLANK = "\u2042";
export type ExamplePart = {
    literal: string;
} | {
    blank: string;
};
export type RequestExample = {
    /** "example:<tool>#<index>". */
    id: string;
    tool: string;
    index: number;
    text: string;
    parts: ExamplePart[];
};
export type ExampleMatch = {
    example: RequestExample;
    /** The longest run of words shared with the request, in tokens. */
    length: number;
    /** Where that run is in the request: [start, end). */
    start: number;
    end: number;
    /** Example words matched in order, anywhere in the request. */
    aligned: number;
    /** Each blank's argument name -> [start, end) of the request under it. */
    regions: Map<string, [number, number]>;
};
/** A tool's example requests, from `providerOptions.syzygy.examples`. */
export declare function toolExamples(tool: LanguageModelV4FunctionTool): string[];
/** "convert {amount} {from}" -> literal words (normalized) and blanks. */
export declare function parseExample(text: string): ExamplePart[];
export declare class ExampleIndex {
    #private;
    readonly examples: RequestExample[];
    readonly store: Store;
    constructor(tools: LanguageModelV4FunctionTool[]);
    /** Examples sharing at least `minLength` words in a row with the request, best first. */
    matches(request: string, minLength?: number): ExampleMatch[];
}
