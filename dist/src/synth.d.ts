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
/** Why synthesis declined to answer. */
export type SynthRefusal = {
    refused: "no-fit";
} | {
    refused: "ambiguous";
    /** An input on which programs that fit every example disagree. */
    probe: number[];
    /** Two programs that fit, with what each gives for the probe. */
    alternatives: {
        program: string;
        output: number;
    }[];
};
/**
 * Find a program that fits every example, or say why there is none.
 *
 * Plain library programs come first; affine fits a * f(xs) + b with small
 * integer coefficients are tried only when no plain program fits. If two
 * fitting programs in that tier give different outputs on a probe input,
 * the examples do not decide the function, and the result is an
 * "ambiguous" refusal naming that input. Otherwise the fitting programs
 * agree, and the simplest one is shown.
 */
export declare function synthesizeOrRefuse(examples: SynthExample[]): SynthResult | SynthRefusal;
/**
 * Find the simplest program that fits every example. Returns null when
 * nothing fits or when the examples fit programs that disagree; use
 * synthesizeOrRefuse to learn which.
 */
export declare function synthesize(examples: SynthExample[]): SynthResult | null;
/** Parse "[1,2,3] -> 14; [4,5] -> 41" into examples. */
export declare function parseSynthSpec(spec: string): SynthExample[];
