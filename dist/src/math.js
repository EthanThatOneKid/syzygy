/**
 * The math lane: exact rational arithmetic.
 *
 * A span decoder should never guess at arithmetic. Expressions are parsed
 * by a small recursive-descent parser (no eval) and evaluated over BigInt
 * fractions, so 2/3 + 5/7 is exactly 29/21, never 1.380952380952381.
 */
export class Fraction {
    numerator;
    denominator;
    constructor(numerator, denominator = 1n) {
        if (denominator === 0n)
            throw new Error("division by zero");
        let n = numerator;
        let d = denominator;
        if (d < 0n) {
            n = -n;
            d = -d;
        }
        const divisor = gcd(n < 0n ? -n : n, d);
        this.numerator = n / divisor;
        this.denominator = d / divisor;
    }
    static parse(text) {
        const trimmed = text.trim();
        if (/^-?\d+$/.test(trimmed))
            return new Fraction(BigInt(trimmed));
        const decimal = /^(-?)(\d+)\.(\d+)$/.exec(trimmed);
        if (decimal) {
            const [, sign, whole, fraction] = decimal;
            const scale = 10n ** BigInt(fraction.length);
            const value = BigInt(whole) * scale + BigInt(fraction);
            return new Fraction(sign === "-" ? -value : value, scale);
        }
        throw new Error(`not a number: ${text}`);
    }
    add(other) {
        return new Fraction(this.numerator * other.denominator + other.numerator * this.denominator, this.denominator * other.denominator);
    }
    subtract(other) {
        return this.add(other.negate());
    }
    multiply(other) {
        return new Fraction(this.numerator * other.numerator, this.denominator * other.denominator);
    }
    divide(other) {
        if (other.numerator === 0n)
            throw new Error("division by zero");
        return new Fraction(this.numerator * other.denominator, this.denominator * other.numerator);
    }
    negate() {
        return new Fraction(-this.numerator, this.denominator);
    }
    power(exponent) {
        if (exponent.denominator !== 1n) {
            throw new Error("only integer exponents are exact");
        }
        const e = exponent.numerator;
        if (e > 1000n || e < -1000n)
            throw new Error("exponent too large");
        if (e >= 0n) {
            return new Fraction(this.numerator ** e, this.denominator ** e);
        }
        if (this.numerator === 0n)
            throw new Error("division by zero");
        return new Fraction(this.denominator ** -e, this.numerator ** -e);
    }
    toString() {
        return this.denominator === 1n
            ? this.numerator.toString()
            : `${this.numerator}/${this.denominator}`;
    }
    toNumber() {
        return Number(this.numerator) / Number(this.denominator);
    }
}
function gcd(a, b) {
    while (b !== 0n) {
        [a, b] = [b, a % b];
    }
    return a === 0n ? 1n : a;
}
/**
 * Evaluate an arithmetic expression exactly. Supports + - * / ^,
 * parentheses, unary minus, integers and decimals. Anything else —
 * identifiers, functions, implicit multiplication — is rejected.
 */
export function evaluateMath(expression) {
    const parser = new Parser(expression);
    const value = parser.parseExpression();
    parser.expectEnd();
    return {
        expression,
        exact: value.toString(),
        decimal: value.toNumber(),
    };
}
class Parser {
    #input;
    #pos = 0;
    constructor(input) {
        this.#input = input;
    }
    parseExpression() {
        let value = this.#parseTerm();
        for (;;) {
            this.#skipSpace();
            const op = this.#input[this.#pos];
            if (op === "+") {
                this.#pos++;
                value = value.add(this.#parseTerm());
            }
            else if (op === "-") {
                this.#pos++;
                value = value.subtract(this.#parseTerm());
            }
            else {
                return value;
            }
        }
    }
    #parseTerm() {
        let value = this.#parseFactor();
        for (;;) {
            this.#skipSpace();
            const op = this.#input[this.#pos];
            if (op === "*") {
                this.#pos++;
                value = value.multiply(this.#parseFactor());
            }
            else if (op === "/") {
                this.#pos++;
                value = value.divide(this.#parseFactor());
            }
            else {
                return value;
            }
        }
    }
    #parseFactor() {
        const base = this.#parseUnary();
        this.#skipSpace();
        if (this.#input[this.#pos] === "^") {
            this.#pos++;
            // Right-associative: 2^3^2 is 2^(3^2).
            return base.power(this.#parseFactor());
        }
        return base;
    }
    #parseUnary() {
        this.#skipSpace();
        if (this.#input[this.#pos] === "-") {
            this.#pos++;
            return this.#parseUnary().negate();
        }
        if (this.#input[this.#pos] === "+") {
            this.#pos++;
            return this.#parseUnary();
        }
        return this.#parseAtom();
    }
    #parseAtom() {
        this.#skipSpace();
        if (this.#input[this.#pos] === "(") {
            this.#pos++;
            const value = this.parseExpression();
            this.#skipSpace();
            if (this.#input[this.#pos] !== ")") {
                throw new Error(`expected ) at position ${this.#pos}`);
            }
            this.#pos++;
            return value;
        }
        const match = /^\d+(?:\.\d+)?/.exec(this.#input.slice(this.#pos));
        if (!match) {
            throw new Error(`expected a number at position ${this.#pos} in "${this.#input}"`);
        }
        this.#pos += match[0].length;
        return Fraction.parse(match[0]);
    }
    expectEnd() {
        this.#skipSpace();
        if (this.#pos !== this.#input.length) {
            throw new Error(`unexpected "${this.#input.slice(this.#pos)}" at position ${this.#pos}`);
        }
    }
    #skipSpace() {
        while (this.#input[this.#pos] === " ")
            this.#pos++;
    }
}
