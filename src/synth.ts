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

interface Candidate {
  program: string;
  code: string;
  run: (xs: number[]) => number;
}

const LIBRARY: Candidate[] = [
  {
    program: "sum(e)",
    code: "(xs) => xs.reduce((a, e) => a + e, 0)",
    run: (xs) => xs.reduce((a, e) => a + e, 0),
  },
  {
    program: "length",
    code: "(xs) => xs.length",
    run: (xs) => xs.length,
  },
  {
    program: "max(e)",
    code: "(xs) => Math.max(...xs)",
    run: (xs) => Math.max(...xs),
  },
  {
    program: "min(e)",
    code: "(xs) => Math.min(...xs)",
    run: (xs) => Math.min(...xs),
  },
  {
    program: "product(e)",
    code: "(xs) => xs.reduce((a, e) => a * e, 1)",
    run: (xs) => xs.reduce((a, e) => a * e, 1),
  },
  {
    program: "sum(e * e)",
    code: "(xs) => xs.reduce((a, e) => a + e * e, 0)",
    run: (xs) => xs.reduce((a, e) => a + e * e, 0),
  },
  {
    program: "sum(e * e * e)",
    code: "(xs) => xs.reduce((a, e) => a + e * e * e, 0)",
    run: (xs) => xs.reduce((a, e) => a + e * e * e, 0),
  },
  {
    program: "max(e) - min(e)",
    code: "(xs) => Math.max(...xs) - Math.min(...xs)",
    run: (xs) => Math.max(...xs) - Math.min(...xs),
  },
  {
    program: "first + last",
    code: "(xs) => xs[0] + xs[xs.length - 1]",
    run: (xs) => xs[0] + xs[xs.length - 1],
  },
  {
    program: "sum of even e",
    code: "(xs) => xs.filter((e) => e % 2 === 0).reduce((a, e) => a + e, 0)",
    run: (xs) => xs.filter((e) => e % 2 === 0).reduce((a, e) => a + e, 0),
  },
  {
    program: "sum of odd e",
    code: "(xs) => xs.filter((e) => e % 2 !== 0).reduce((a, e) => a + e, 0)",
    run: (xs) => xs.filter((e) => e % 2 !== 0).reduce((a, e) => a + e, 0),
  },
  {
    program: "alternating sum(e)",
    code: "(xs) => xs.reduce((a, e, i) => a + (i % 2 === 0 ? e : -e), 0)",
    run: (xs) => xs.reduce((a, e, i) => a + (i % 2 === 0 ? e : -e), 0),
  },
  {
    program: "count of positive e",
    code: "(xs) => xs.filter((e) => e > 0).length",
    run: (xs) => xs.filter((e) => e > 0).length,
  },
];

/**
 * Find the simplest program in the library that fits every example, also
 * trying affine fits a * f(xs) + b with small integer coefficients over the
 * library. Returns null when nothing verifies.
 */
export function synthesize(examples: SynthExample[]): SynthResult | null {
  if (examples.length === 0) return null;
  const fits = (run: (xs: number[]) => number) =>
    examples.every((example) => run(example.input) === example.output);

  for (const candidate of LIBRARY) {
    if (fits(candidate.run)) {
      return {
        program: candidate.program,
        code: candidate.code,
        examplesChecked: examples.length,
      };
    }
  }

  for (const candidate of LIBRARY) {
    for (let a = -3; a <= 3; a++) {
      if (a === 0 || a === 1) continue;
      for (let b = -10; b <= 10; b++) {
        const run = (xs: number[]) => a * candidate.run(xs) + b;
        if (fits(run)) {
          return {
            program: `${a} * ${candidate.program} + ${b}`,
            code: `(xs) => ${a} * (${candidate.code})(xs) + ${b}`,
            examplesChecked: examples.length,
          };
        }
      }
    }
  }
  return null;
}

/** Parse "[1,2,3] -> 14; [4,5] -> 41" into examples. */
export function parseSynthSpec(spec: string): SynthExample[] {
  return spec.split(";").map((part) => {
    const match = /^\s*\[([^\]]*)\]\s*->\s*(-?\d+(?:\.\d+)?)\s*$/.exec(part);
    if (!match) throw new Error(`cannot parse synth example: "${part}"`);
    const input =
      match[1].trim() === ""
        ? []
        : match[1].split(",").map((n) => Number(n.trim()));
    if (input.some((n) => Number.isNaN(n))) {
      throw new Error(`cannot parse synth example: "${part}"`);
    }
    return { input, output: Number(match[2]) };
  });
}
