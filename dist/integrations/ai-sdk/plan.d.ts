/**
 * Several tool calls for one request (#13).
 *
 * Parallel: a request is split at clear boundaries (";", "?" or "!" between
 * sentences, "and", "and also", "and then", "then"). Each part is routed on its
 * own, and every part's call goes out in the same step. A split is kept only
 * when every part routes, so "convert 10 km to miles and tell me a joke"
 * stays one call. A boundary inside an argument of the whole request's call is
 * never split: "add 2 and 3" stays one call.
 *
 * Chained: a later part that doesn't route alone but refers back to the part
 * before it ("it", "that", "this", "the result", "the answer") waits for that
 * part's result. The reference is replaced by a value copied from the result,
 * and the part is routed again. The call is kept only when an argument holds
 * the copied value whole and another argument comes from the request's own
 * words. The copied value is cited as `tool:<name>`.
 */
import type { JSONValue, LanguageModelV4FunctionTool } from "@ai-sdk/provider";
import { type RouteOptions, type RoutedCall } from "./router.ts";
export type PlanPart = {
    /** [start, end) of the part in the request. */
    start: number;
    end: number;
    text: string;
    /** The part's own call, or null for a part that waits for the part before it. */
    call: RoutedCall | null;
    /** For a waiting part: the phrase that refers back, in the request. */
    reference?: {
        start: number;
        end: number;
        text: string;
    };
};
/** A tool result a later part can copy from. */
export type EarlierResult = {
    /** Its document id: "tool:<name>", or "tool:<name>#2" for a repeat. */
    id: string;
    toolName: string;
    output: JSONValue;
};
/**
 * Result fields a later call may copy, in order, for syzygy's own tools. A
 * tool can declare its own with `providerOptions.syzygy.result`.
 */
export declare const BUILT_IN_RESULT_PATHS: Record<string, string[]>;
/** Split a request into parts with their calls; null when it is one ask. */
export declare function planCalls(request: string, tools: LanguageModelV4FunctionTool[], options: RouteOptions): PlanPart[] | null;
/**
 * Route a waiting part with its reference replaced by a value copied from the
 * earlier result. Null when no value gives a call that uses it whole and also
 * reads the request's own words.
 */
export declare function chainCall(request: string, part: PlanPart, earlier: EarlierResult, tools: LanguageModelV4FunctionTool[], options: RouteOptions): RoutedCall | null;
