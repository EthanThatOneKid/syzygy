/**
 * Zero-weights tool routing for the syzygy model: pick one of the tools a
 * developer passed in and fill its arguments from spans of the request.
 *
 * 1. Parsers: a tool with a parser (built in for syzygy's own exactMath and
 *    synthesizeFunction, or passed as `toolParsers`) runs it on the request.
 *    The longest parse wins.
 * 2. Schema: every other tool is scored by the keywords it shares with the
 *    request (name, description, property names, enum and example values),
 *    and its arguments are filled by type from the request.
 * 3. A tool is called only when every required argument is filled.
 *
 * Every argument records the [start, end) characters of the request it came
 * from. See experiments/tool-router for how far this gets on real wording.
 */
import type { LanguageModelV4FunctionTool } from "@ai-sdk/provider";
import { type Engine } from "../../mod.ts";
/** A filled argument and where it came from in the request. */
export type ArgumentSpan = {
    name: string;
    start: number;
    end: number;
    text: string;
    /**
     * For a chained call (plan.ts): the argument holds a value copied from an
     * earlier tool result, in place of the words at [start, end) that referred
     * to it. `text` is the argument as read, with the value in it.
     */
    from?: {
        id: string;
        start: number;
        end: number;
        text: string;
    };
};
export type ParsedCall = {
    input: Record<string, unknown>;
    arguments: ArgumentSpan[];
};
/** Turns a request into a tool's input, or null when it doesn't apply. */
export type ToolParser = (request: string) => ParsedCall | null;
export type RoutedCall = ParsedCall & {
    toolName: string;
    method: "parser" | "example" | "schema" | "coverage";
    score: number;
    /** For method "example": the example request the choice cites. */
    example?: {
        id: string;
        text: string;
        start: number;
        end: number;
    };
};
export type RouteOptions = {
    toolParsers?: Record<string, ToolParser>;
    /** Restrict the choice to one tool (toolChoice { type: "tool" }). */
    onlyTool?: string;
    engine: Engine;
    /** The routing stages, in order; default DEFAULT_ROUTE_STAGES. */
    routeStages?: RouteStage[];
};
/**
 * One way of choosing a tool. Stages run in order and the first call wins, so
 * a stage only sees requests the stages before it passed on.
 */
export type RouteStage = {
    name: string;
    route: (request: string, tools: LanguageModelV4FunctionTool[], options: RouteOptions) => RoutedCall | null;
};
/** Parsers for syzygy's own tools (integrations/ai-sdk/tools.ts). */
export declare const BUILT_IN_PARSERS: Record<string, ToolParser>;
/** Parsers: a tool with a parser runs it. The longest parse wins. */
export declare const parserStage: RouteStage;
/**
 * Examples (#12): the example sharing the longest run of words with the
 * request wins, if the request text under its blanks fills the tool's
 * required arguments. Tools without examples are left to the next stage.
 */
export declare const exampleStage: RouteStage;
/**
 * Schema: tools without parsers, scored by the keywords they share with the
 * request; the best one whose required arguments all fill wins.
 */
export declare const schemaStage: RouteStage;
export declare const DEFAULT_ROUTE_STAGES: RouteStage[];
export declare function routeToolCall(request: string, tools: LanguageModelV4FunctionTool[], options: RouteOptions): RoutedCall | null;
/** Fill a tool's input from its JSON schema, by type. */
export declare function fillFromSchema(request: string, tool: LanguageModelV4FunctionTool, engine: Engine, 
/**
 * Where each argument must be found, by name: [start, end) of the request.
 * An argument with a region is searched only there, and free text takes the
 * region itself. Others are searched in the whole request, as before.
 */
regions?: Map<string, [number, number]>): {
    call: ParsedCall;
    method: RoutedCall["method"];
} | null;
/** Keywords a tool is known by: name parts, description, properties, values. */
export declare function toolVocabulary(tool: LanguageModelV4FunctionTool): Set<string>;
