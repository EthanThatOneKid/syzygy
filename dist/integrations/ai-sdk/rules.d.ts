/**
 * Rule sets and readers for syzygy's own tools (#11). The vocabulary is closed
 * on purpose: only the words listed here, no other synonyms.
 *
 * - Numbers: number words up to the thousands ("forty-two" -> 42).
 * - Fractions: half, third, quarter, fifth to tenth, singular and plural,
 *   after a number or "a"/"an" ("two thirds" -> 2/3, "a half" -> 1/2).
 * - Operators: plus, minus, times, "multiplied by", "divided by", over.
 * - Arithmetic forms: "add X and Y", "subtract X from Y", "multiply X by Y",
 *   "divide X by Y", "half of X".
 * - Function examples: `[..] => n`, `[..] gives n`, `[..] into n` and
 *   `f([..]) = n` become `[..] -> n`; examples joined by "," or "and" are
 *   joined by ";" (only between two examples).
 */
import { type SynthExample } from "../../mod.ts";
import { type Piece, type Reader, type RuleSet } from "./rewrite.ts";
export declare const NUMBER_WORDS: RuleSet;
export declare const isInteger: (p: Piece) => boolean;
/** A number, a fraction, or a parenthesized expression a rule produced. */
export declare const isNumber: (p: Piece) => boolean;
export declare const FRACTION_WORDS: RuleSet;
export declare const OPERATOR_WORDS: RuleSet;
export declare const ARITHMETIC_FORMS: RuleSet;
/** Every word the arithmetic rule sets understand as an operation. */
export declare const OPERATION_WORDS: Set<string>;
/**
 * Reject a span whose neighbor, skipping connective words, is a number, an
 * operator or an operation word: the request meant more than the span, so a
 * call with only the span would be confidently wrong. Better no call.
 */
export declare function partialParseGuard(operations?: Set<string>, connectives?: Set<string>): NonNullable<Reader["guard"]>;
export declare const ARITHMETIC_RULE_SETS: RuleSet[];
export declare const MATH_READER: Reader<string>;
export declare const FUNCTION_EXAMPLE_NOTATION: RuleSet;
/** Runs after the notation set, so both neighbors are already examples. */
export declare const FUNCTION_EXAMPLE_SEPARATORS: RuleSet;
export declare const SYNTH_READER: Reader<SynthExample[]>;
