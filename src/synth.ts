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

/** Why synthesis declined to answer. */
export type SynthRefusal =
  | { refused: "no-fit" }
  | {
      refused: "ambiguous";
      /** An input on which programs that fit every example disagree. */
      probe: number[];
      /** Two programs that fit, with what each gives for the probe. */
      alternatives: { program: string; output: number }[];
    };

interface Fit extends Candidate {
  /** Lower is simpler. Plain library programs beat any affine program. */
  cost: number;
}

/** Inputs used to tell fitting programs apart, shortest first. */
const PROBES: number[][] = [
  [5],
  [-3],
  [0],
  [2, 7],
  [6, 1],
  [1, 2, 3],
  [4, -1, 6],
  [3, 3, 8, 2],
];

/** Render a * f + b, e.g. "2 * sum(e) + 1" or "-2 * (max(e) - min(e)) - 3". */
function affineProgram(a: number, program: string, b: number): string {
  const f = /^[a-z]+(\([^()]*\))?$/.test(program) ? program : `(${program})`;
  if (b === 0) return `${a} * ${f}`;
  return `${a} * ${f} ${b < 0 ? "-" : "+"} ${Math.abs(b)}`;
}

/** Every library program, and every affine a * f(xs) + b, that fits all the examples. */
function fits(examples: SynthExample[]): Fit[] {
  const matches = (run: (xs: number[]) => number) =>
    examples.every((e) => run(e.input) === e.output);
  const found: Fit[] = [];
  LIBRARY.forEach((candidate, i) => {
    if (matches(candidate.run)) found.push({ ...candidate, cost: i / 100 });
  });
  LIBRARY.forEach((candidate, i) => {
    for (let a = -3; a <= 3; a++) {
      if (a === 0 || a === 1) continue;
      for (let b = -10; b <= 10; b++) {
        const run = (xs: number[]) => a * candidate.run(xs) + b;
        if (!matches(run)) continue;
        // Simplicity prior: fewer signs flipped, then smaller constants, then library order.
        const cost =
          1 +
          (a < 0 ? 1 : 0) +
          (b < 0 ? 1 : 0) +
          Math.abs(a) / 10 +
          Math.abs(b) / 100 +
          i / 10_000;
        found.push({
          program: affineProgram(a, candidate.program, b),
          code: `(xs) => ${a} * (${candidate.code})(xs) + ${b}`,
          run,
          cost,
        });
      }
    }
  });
  return found.sort((x, y) => x.cost - y.cost);
}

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
export function synthesizeOrRefuse(
  examples: SynthExample[],
): SynthResult | SynthRefusal {
  if (examples.length === 0) return { refused: "no-fit" };
  const all = fits(examples);
  if (all.length === 0) return { refused: "no-fit" };
  const best = all[0];
  const plain = (fit: Fit) => fit.cost < 1;
  const tier = all.filter((fit) => plain(fit) === plain(best));
  for (const probe of PROBES) {
    const expected = best.run(probe);
    if (!Number.isFinite(expected)) continue;
    const other = tier.find((fit) => {
      const output = fit.run(probe);
      return Number.isFinite(output) && output !== expected;
    });
    if (other) {
      return {
        refused: "ambiguous",
        probe,
        alternatives: [
          { program: best.program, output: expected },
          { program: other.program, output: other.run(probe) },
        ],
      };
    }
  }
  return {
    program: best.program,
    code: best.code,
    examplesChecked: examples.length,
  };
}

/**
 * Find the simplest program that fits every example. Returns null when
 * nothing fits or when the examples fit programs that disagree; use
 * synthesizeOrRefuse to learn which.
 */
export function synthesize(examples: SynthExample[]): SynthResult | null {
  const result = synthesizeOrRefuse(examples);
  return "refused" in result ? null : result;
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
