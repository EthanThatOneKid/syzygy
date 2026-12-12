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
import { evaluateMath, parseSynthSpec, type SynthExample } from "../../mod.ts";
import {
  type Piece,
  pattern,
  phrase,
  type Reader,
  type Rule,
  type RuleSet,
  word,
} from "./rewrite.ts";

const UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000 };

const isNumberWord = (w: string) =>
  w.split("-").every((part) => part in UNITS || part in TENS || part in SCALES);

/** "forty-two", "three hundred and five", "two thousand twenty" -> digits. */
/**
 * Number words are read while they still form one number, by place: within a
 * group (before "hundred" or "thousand"), at most one tens word and then one
 * unit, and a teen or zero stands alone. "twenty one" is 21 and "three hundred
 * and five" is 305, but "one two" is two numbers.
 */
type NumberState = {
  total: number;
  current: number;
  tens: boolean;
  unit: boolean;
  closed: boolean; // a teen or zero ends its group
  hundred: boolean;
  thousand: boolean;
};

const START: NumberState = {
  total: 0,
  current: 0,
  tens: false,
  unit: false,
  closed: false,
  hundred: false,
  thousand: false,
};

/** The state after one more word part, or null when it starts a new number. */
function step(s: NumberState, part: string): NumberState | null {
  if (part in TENS) {
    if (s.tens || s.unit || s.closed) return null;
    return { ...s, current: s.current + TENS[part], tens: true };
  }
  if (part in UNITS) {
    const value = UNITS[part];
    if (s.unit || s.closed) return null;
    if (value >= 10 || value === 0) {
      if (s.tens) return null;
      return { ...s, current: s.current + value, closed: true };
    }
    return { ...s, current: s.current + value, unit: true };
  }
  if (part === "hundred") {
    if (s.hundred || s.current >= 100) return null;
    return {
      ...s,
      current: (s.current || 1) * 100,
      hundred: true,
      tens: false,
      unit: false,
      closed: false,
    };
  }
  if (part === "thousand") {
    if (s.thousand) return null;
    return {
      ...START,
      total: s.total + (s.current || 1) * 1000,
      thousand: true,
    };
  }
  return null;
}

/** "forty-two", "three hundred and five", "two thousand twenty" -> digits. */
const numberWords: Rule = {
  name: "number words",
  apply: (pieces, i) => {
    let state = START;
    let n = 0;
    while (true) {
      const w = word(pieces[i + n]);
      if (w && isNumberWord(w)) {
        // A hyphenated word is one piece: all its parts fit, or it isn't read.
        let next: NumberState | null = state;
        for (const part of w.split("-")) next = next && step(next, part);
        if (!next) break;
        state = next;
        n++;
      } else if (
        // "and" inside a number only after a scale word: "one hundred and five".
        w === "and" &&
        word(pieces[i + n - 1]) in SCALES &&
        isNumberWord(word(pieces[i + n + 1]))
      ) {
        n++;
      } else break;
    }
    // An "and" the next word didn't continue belongs to the sentence.
    while (n > 0 && word(pieces[i + n - 1]) === "and") n--;
    if (n === 0) return null;
    return { length: n, text: String(state.total + state.current) };
  },
};

export const NUMBER_WORDS: RuleSet = {
  purpose: "numbers written in words",
  rules: [numberWords],
};

const DENOMINATORS: Record<string, number> = {
  half: 2,
  halves: 2,
  third: 3,
  thirds: 3,
  quarter: 4,
  quarters: 4,
  fifth: 5,
  fifths: 5,
  sixth: 6,
  sixths: 6,
  seventh: 7,
  sevenths: 7,
  eighth: 8,
  eighths: 8,
  ninth: 9,
  ninths: 9,
  tenth: 10,
  tenths: 10,
};

export const isInteger = (p: Piece) => /^\d+$/.test(p.text);
/** A number, a fraction, or a parenthesized expression a rule produced. */
export const isNumber = (p: Piece) =>
  /^-?\d+(?:\.\d+)?(?:\/\d+)?$/.test(p.text) || /^\(.*\)$/.test(p.text);
const isDenominator = (p: Piece) => word(p) in DENOMINATORS;

export const FRACTION_WORDS: RuleSet = {
  purpose: "fractions written in words",
  rules: [
    pattern(
      "n ths",
      [isInteger, isDenominator],
      ([n, d]) => `${n}/${DENOMINATORS[d.toLowerCase()]}`,
    ),
    pattern(
      "a th",
      ["a", isDenominator],
      ([d]) => `1/${DENOMINATORS[d.toLowerCase()]}`,
    ),
    pattern(
      "an th",
      ["an", isDenominator],
      ([d]) => `1/${DENOMINATORS[d.toLowerCase()]}`,
    ),
  ],
};

export const OPERATOR_WORDS: RuleSet = {
  purpose: "operators written in words",
  rules: [
    phrase("multiplied by", "*"),
    phrase("divided by", "/"),
    phrase("plus", "+"),
    phrase("minus", "-"),
    phrase("times", "*"),
    phrase("over", "/"),
  ],
};

/** Parenthesize an operand unless it is a plain number. */
const operand = (text: string) =>
  /^\d+(?:\.\d+)?$/.test(text) ? text : `(${text})`;

export const ARITHMETIC_FORMS: RuleSet = {
  purpose: "arithmetic written as an instruction",
  rules: [
    pattern(
      "add X and Y",
      ["add", isNumber, "and", isNumber],
      ([x, y]) => `${operand(x)} + ${operand(y)}`,
    ),
    pattern(
      "subtract X from Y",
      ["subtract", isNumber, "from", isNumber],
      ([x, y]) => `${operand(y)} - ${operand(x)}`,
    ),
    pattern(
      "multiply X by Y",
      ["multiply", isNumber, "by", isNumber],
      ([x, y]) => `${operand(x)} * ${operand(y)}`,
    ),
    pattern(
      "divide X by Y",
      ["divide", isNumber, "by", isNumber],
      ([x, y]) => `${operand(x)} / ${operand(y)}`,
    ),
    pattern(
      "half of X",
      ["half", "of", isNumber],
      ([x]) => `1/2 * ${operand(x)}`,
    ),
  ],
};

/** Every word the arithmetic rule sets understand as an operation. */
export const OPERATION_WORDS = new Set([
  "plus",
  "minus",
  "times",
  "multiplied",
  "divided",
  "over",
  "add",
  "subtract",
  "multiply",
  "divide",
  "half",
]);
const CONNECTIVES = new Set([
  "to",
  "and",
  "from",
  "by",
  "of",
  "away",
  "with",
  "than",
  "then",
]);

/**
 * Reject a span whose neighbor, skipping connective words, is a number, an
 * operator or an operation word: the request meant more than the span, so a
 * call with only the span would be confidently wrong. Better no call.
 */
export function partialParseGuard(
  operations: Set<string> = OPERATION_WORDS,
  connectives: Set<string> = CONNECTIVES,
): NonNullable<Reader["guard"]> {
  const meaningful = (
    pieces: Piece[],
    k: number,
    step: 1 | -1,
  ): Piece | undefined => {
    while (pieces[k] && connectives.has(word(pieces[k]))) k += step;
    return pieces[k];
  };
  const partial = (p: Piece | undefined) =>
    !!p &&
    (isNumber(p) || /^[+\-*/^]$/.test(p.text) || operations.has(word(p)));
  return (pieces, i, j) =>
    !partial(meaningful(pieces, i - 1, -1)) &&
    !partial(meaningful(pieces, j + 1, 1));
}

export const ARITHMETIC_RULE_SETS = [
  NUMBER_WORDS,
  FRACTION_WORDS,
  OPERATOR_WORDS,
  ARITHMETIC_FORMS,
];

export const MATH_READER: Reader<string> = {
  purpose: "an arithmetic expression",
  ruleSets: ARITHMETIC_RULE_SETS,
  accept: (text) => {
    if (!/[+\-*/^]/.test(text) || !/\d/.test(text)) return null;
    try {
      return evaluateMath(text).exact;
    } catch {
      return null;
    }
  },
  guard: partialParseGuard(),
  // An expression starts with a digit, ".", "(" or "-", and ends with a digit
  // or ")". Pieces the rules built ("6 * 7") count by their own ends.
  edge: (p, side) => (side === "start" ? /^[-(.\d]/ : /[\d)]$/).test(p.text),
};

const isList = (p: Piece) => /^\[.*\]$/.test(p.text);
const isPlainNumber = (p: Piece) => /^-?\d+(?:\.\d+)?$/.test(p.text);
const isName = (p: Piece) => /^[A-Za-z_]\w*$/.test(p.text);

export const FUNCTION_EXAMPLE_NOTATION: RuleSet = {
  purpose: "function examples in other notations",
  rules: [
    pattern(
      "f([..]) = n",
      [isName, "(", isList, ")", "=", isPlainNumber],
      ([, list, n]) => `${list} -> ${n}`,
    ),
    ...["->", "=>", "gives", "into"].map((arrow) =>
      pattern(
        `[..] ${arrow} n`,
        [isList, arrow, isPlainNumber],
        ([list, n]) => `${list} -> ${n}`,
      ),
    ),
  ],
};

const isExample = (p: Piece | undefined) =>
  !!p && /^\[.*\] -> -?[\d.]+$/.test(p.text);

/** Runs after the notation set, so both neighbors are already examples. */
export const FUNCTION_EXAMPLE_SEPARATORS: RuleSet = {
  purpose: "separators between function examples",
  rules: [
    {
      name: "example , example -> example ; example",
      apply: (pieces, i) =>
        [",", "and"].includes(word(pieces[i])) &&
        isExample(pieces[i - 1]) &&
        isExample(pieces[i + 1])
          ? { length: 1, text: ";" }
          : null,
    },
  ],
};

export const SYNTH_READER: Reader<SynthExample[]> = {
  purpose: "input/output examples of a function",
  ruleSets: [FUNCTION_EXAMPLE_NOTATION, FUNCTION_EXAMPLE_SEPARATORS],
  // Examples start at a list and end at a number.
  edge: (p, side) =>
    side === "start" ? p.text.startsWith("[") : /\d$/.test(p.text),
  maxPieces: 400,
  accept: (text) => {
    if (!text.includes("->")) return null;
    try {
      const examples = parseSynthSpec(text);
      return examples.length > 0 ? examples : null;
    } catch {
      return null;
    }
  },
};
