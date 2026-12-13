/**
 * The synthesis lane: examples in, verified function out.
 *
 * Candidate programs are enumerated from a small library, simplest first,
 * and a candidate only wins if it reproduces every example exactly. When
 * nothing fits, the lane says so instead of shipping a guess.
 */
export interface SynthExample {
    input: number[];
    output: number;
}
export interface SynthResult {
    /** Human-readable program, e.g. "sum(e * e)". */
    program: string;
    /** The program as a JavaScript arrow function over `xs`. */
    code: string;
    examplesChecked: number;
}
/**
 * Find the simplest program in the library that fits every example, also
 * trying affine fits a * f(xs) + b with small integer coefficients over the
 * library. Returns null when nothing verifies.
 */
export declare function synthesize(examples: SynthExample[]): SynthResult | null;
/** Parse "[1,2,3] -> 14; [4,5] -> 41" into examples. */
export declare function parseSynthSpec(spec: string): SynthExample[];
