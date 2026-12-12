/**
 * The math lane: exact rational arithmetic.
 *
 * A span decoder should never guess at arithmetic. Expressions are parsed
 * by a small recursive-descent parser (no eval) and evaluated over BigInt
 * fractions, so 2/3 + 5/7 is exactly 29/21, never 1.380952380952381.
 */
export class Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;

  constructor(numerator: bigint, denominator: bigint = 1n) {
    if (denominator === 0n) throw new Error("division by zero");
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

  static parse(text: string): Fraction {
    const trimmed = text.trim();
    if (/^-?\d+$/.test(trimmed)) return new Fraction(BigInt(trimmed));
    const decimal = /^(-?)(\d+)\.(\d+)$/.exec(trimmed);
    if (decimal) {
      const [, sign, whole, fraction] = decimal;
      const scale = 10n ** BigInt(fraction.length);
      const value = BigInt(whole) * scale + BigInt(fraction);
      return new Fraction(sign === "-" ? -value : value, scale);
    }
    throw new Error(`not a number: ${text}`);
  }

  add(other: Fraction): Fraction {
    return new Fraction(
      this.numerator * other.denominator +
        other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  subtract(other: Fraction): Fraction {
    return this.add(other.negate());
  }

  multiply(other: Fraction): Fraction {
    return new Fraction(
      this.numerator * other.numerator,
      this.denominator * other.denominator,
    );
  }

  divide(other: Fraction): Fraction {
    if (other.numerator === 0n) throw new Error("division by zero");
    return new Fraction(
      this.numerator * other.denominator,
      this.denominator * other.numerator,
    );
  }

  negate(): Fraction {
    return new Fraction(-this.numerator, this.denominator);
  }

  power(exponent: Fraction): Fraction {
    if (exponent.denominator !== 1n) {
      throw new Error("only integer exponents are exact");
    }
    const e = exponent.numerator;
    if (e > 1000n || e < -1000n) throw new Error("exponent too large");
    if (e >= 0n) {
      return new Fraction(
        this.numerator ** e,
        this.denominator ** e,
      );
    }
    if (this.numerator === 0n) throw new Error("division by zero");
    return new Fraction(
      this.denominator ** -e,
      this.numerator ** -e,
    );
  }

  toString(): string {
    return this.denominator === 1n
      ? this.numerator.toString()
      : `${this.numerator}/${this.denominator}`;
  }

  toNumber(): number {
    return Number(this.numerator) / Number(this.denominator);
  }
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a === 0n ? 1n : a;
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
export function evaluateMath(expression: string): MathResult {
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
  #input: string;
  #pos = 0;

  constructor(input: string) {
    this.#input = input;
  }

  parseExpression(): Fraction {
    let value = this.#parseTerm();
    for (;;) {
      this.#skipSpace();
      const op = this.#input[this.#pos];
      if (op === "+") {
        this.#pos++;
        value = value.add(this.#parseTerm());
      } else if (op === "-") {
        this.#pos++;
        value = value.subtract(this.#parseTerm());
      } else {
        return value;
      }
    }
  }

  #parseTerm(): Fraction {
    let value = this.#parseFactor();
    for (;;) {
      this.#skipSpace();
      const op = this.#input[this.#pos];
      if (op === "*") {
        this.#pos++;
        value = value.multiply(this.#parseFactor());
      } else if (op === "/") {
        this.#pos++;
        value = value.divide(this.#parseFactor());
      } else {
        return value;
      }
    }
  }

  #parseFactor(): Fraction {
    const base = this.#parseUnary();
    this.#skipSpace();
    if (this.#input[this.#pos] === "^") {
      this.#pos++;
      // Right-associative: 2^3^2 is 2^(3^2).
      return base.power(this.#parseFactor());
    }
    return base;
  }

  #parseUnary(): Fraction {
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

  #parseAtom(): Fraction {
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
      throw new Error(
        `expected a number at position ${this.#pos} in "${this.#input}"`,
      );
    }
    this.#pos += match[0].length;
    return Fraction.parse(match[0]);
  }

  expectEnd(): void {
    this.#skipSpace();
    if (this.#pos !== this.#input.length) {
      throw new Error(
        `unexpected "${this.#input.slice(this.#pos)}" at position ${this.#pos}`,
      );
    }
  }

  #skipSpace(): void {
    while (this.#input[this.#pos] === " ") this.#pos++;
  }
}
