/**
 * Looser argument matching for the router (#10), with a small, closed rule
 * set and no stemmer:
 *
 * - Normalization: lowercase, singular (-s, -es, -ies) and US/UK spelling
 *   pairs (-re/-er, -ise/-ize, -our/-or), applied the same way to the
 *   request, enum values and tool words.
 * - Aliases a tool declares, `providerOptions.syzygy.aliases`, map request
 *   words to enum values (abbreviations can't be guessed).
 * - Cue words: when several properties share an enum, a value after
 *   "to"/"into"/"in"/"as" binds to the target-like property, and a value right
 *   after a number or "from" binds to the source-like one.
 *
 * Positions always refer to the original request text.
 */
import type { JSONSchema7, LanguageModelV4FunctionTool } from "@ai-sdk/provider";
export declare function normalizeWord(word: string): string;
/** Content words of a text, normalized. */
export declare function normalizedKeywords(text: string): Set<string>;
/** A tool's declared aliases: request word -> enum value. */
export declare function toolAliases(tool: LanguageModelV4FunctionTool): Record<string, string>;
export type EnumPick = {
    start: number;
    end: number;
    value: string | number;
};
/**
 * Pick a value for every enum property from the request. Properties with the
 * same set of enum values are assigned together, using cue words.
 */
export declare function pickEnums(request: string, properties: [string, JSONSchema7][], aliases: Record<string, string>): Map<string, EnumPick>;
