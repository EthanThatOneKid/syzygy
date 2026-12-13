/**
 * The math lane: exact rational arithmetic.
 *
 * A span decoder should never guess at arithmetic. Expressions are parsed
 * by a small recursive-descent parser (no eval) and evaluated over BigInt
 * fractions, so 2/3 + 5/7 is exactly 29/21, never 1.380952380952381.
 */
export declare class Fraction {
    readonly numerator: bigint;
    readonly denominator: bigint;
    constructor(numerator: bigint, denominator?: bigint);
    static parse(text: string): Fraction;
    add(other: Fraction): Fraction;
    subtract(other: Fraction): Fraction;
    multiply(other: Fraction): Fraction;
    divide(other: Fraction): Fraction;
    negate(): Fraction;
    power(exponent: Fraction): Fraction;
    toString(): string;
    toNumber(): number;
}
export interface MathResult {
    expression: string;
    /** Exact result, e.g. "29/21". */
    exact: string;
    decimal: number;
}
/**
 * Evaluate an arithmetic expression exactly. Supports + - * / ^,
 * parentheses, unary minus, integers and decimals. Anything else —
 * identifiers, functions, implicit multiplication — is rejected.
 */
export declare function evaluateMath(expression: string): MathResult;
