/**
 * Answers from tool results (#9). An answer is a list of parts, and every part
 * is copied from a document, so it can be cited by position:
 *
 * - `tool:<name>`: the result's canonical JSON (keys sorted, no spaces). A
 *   string value is cited by its characters inside the quotes.
 * - `input:<name>`: the call's input, as canonical JSON.
 * - `template:<name>`: the template, for its fixed words.
 *
 * Only formatting between copied parts (": ", line breaks) is uncited.
 *
 * Answers come from a chain of strategies; the first that answers wins. The
 * default chain is errors and refusals, the template, the `text` field, fields
 * named like the request, the first scalar, then `key: value` lines. Put your
 * own strategy in front: `answerStrategies: [mine, ...DEFAULT_ANSWER_STRATEGIES]`.
 */
import type { JSONValue } from "@ai-sdk/provider";
export type AnswerPart = {
    text: string;
    /**
     * The document the text is copied from, and where. Null only for
     * formatting between copied parts (": ", a line break), which is not cited.
     */
    source: {
        id: string;
        start: number;
        end: number;
    } | null;
};
export type AnswerContext = {
    request: string;
    toolName: string;
    /** The result document's id: "tool:<name>", or "tool:<name>#2" for a repeat. */
    resultId: string;
    output: JSONValue;
    result: CanonicalJson;
    input: CanonicalJson | null;
    inputId: string;
    /** The template for this tool, if any. */
    template: string | undefined;
    templateId: string;
};
export type AnswerStrategy = {
    name: string;
    answer: (context: AnswerContext) => AnswerPart[] | null;
};
/** Templates for syzygy's own tools. */
export declare const BUILT_IN_TEMPLATES: Record<string, string>;
export type CanonicalJson = {
    text: string;
    /** Dotted path ("a.b.0") -> [start, end) of the value in `text`. */
    at: Map<string, [number, number]>;
    values: Map<string, JSONValue>;
};
export declare function canonicalJson(value: JSONValue): CanonicalJson;
/** A value as answer text: a string as is, anything else as JSON. */
export declare function valueText(value: JSONValue): string;
/** An error or a refusal is answered as what it is, never templated. */
export declare const failureAnswer: AnswerStrategy;
/**
 * A template: fixed words with {placeholders}. A placeholder is a dotted path
 * into the result, or `input.<path>` into the call's input. Any placeholder
 * without a value drops the template.
 */
export declare const templateAnswer: AnswerStrategy;
export declare const textFieldAnswer: AnswerStrategy;
/** Fields whose names share words with the request: "what's the temperature" -> temperature. */
export declare const relevantFieldsAnswer: AnswerStrategy;
export declare const firstScalarAnswer: AnswerStrategy;
export declare const keyValueAnswer: AnswerStrategy;
export declare const DEFAULT_ANSWER_STRATEGIES: AnswerStrategy[];
/** The first strategy's answer, and which strategy gave it. */
export declare function answer(context: AnswerContext, strategies?: AnswerStrategy[]): {
    strategy: string;
    parts: AnswerPart[];
} | null;
