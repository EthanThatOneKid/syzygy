import { test } from "bun:test";
import { evaluateMath } from "../../mod.ts";
import { assertEquals } from "../../tests/assert.ts";
import {
  lex,
  pattern,
  read,
  type Reader,
  readerParser,
  rewrite,
  type RuleSet,
} from "./rewrite.ts";
import { ARITHMETIC_RULE_SETS, MATH_READER, SYNTH_READER } from "./rules.ts";

const canonical = (request: string) =>
  read(request, MATH_READER)?.canonical ?? null;
const value = (request: string) => {
  const c = canonical(request);
  return c === null ? null : evaluateMath(c).exact;
};

test("number and fraction words become digits", () => {
  assertEquals(rewrite(lex("forty-two"), ARITHMETIC_RULE_SETS)[0].text, "42");
  assertEquals(
    rewrite(lex("three hundred and five"), ARITHMETIC_RULE_SETS)[0].text,
    "305",
  );
  assertEquals(
    rewrite(lex("two thousand twenty"), ARITHMETIC_RULE_SETS)[0].text,
    "2020",
  );
  assertEquals(rewrite(lex("two thirds"), ARITHMETIC_RULE_SETS)[0].text, "2/3");
  assertEquals(rewrite(lex("a quarter"), ARITHMETIC_RULE_SETS)[0].text, "1/4");
  assertEquals(rewrite(lex("one half"), ARITHMETIC_RULE_SETS)[0].text, "1/2");
});

test("operator words and arithmetic forms", () => {
  assertEquals(value("what is two thirds plus five sevenths"), "29/21");
  assertEquals(value("nine times twelve"), "108");
  assertEquals(value("ten divided by four"), "5/2");
  assertEquals(value("three over eight minus one eighth"), "1/4");
  assertEquals(value("multiply 6 by 7"), "42");
  assertEquals(value("subtract one sixth from one half"), "1/3");
  assertEquals(value("add 3/4 and 1/8"), "7/8");
  assertEquals(value("divide 3/5 by 2"), "3/10");
  assertEquals(value("what's half of 3/7"), "3/14");
  // Symbols still work, unchanged.
  assertEquals(value("what is (1/3)^2 - 1/9?"), "0");
});

test("positions point at the original words", () => {
  const request = "please compute two thirds plus five sevenths, thanks";
  const r = read(request, MATH_READER)!;
  assertEquals(r.text, "two thirds plus five sevenths");
  assertEquals(request.slice(r.start, r.end), r.text);
  assertEquals(r.canonical, "2/3 + 5/7");
});

test("partial-parse guard: no call rather than half a call", () => {
  // Outside the closed vocabulary: the operation word or second number is
  // next to the only span that parses, so nothing is accepted.
  assertEquals(canonical("sum 2/9 with 5/9"), null);
  assertEquals(canonical("2/7 and then 3/7 more"), null);
  // A lone expression with unrelated words around it is fine.
  assertEquals(canonical("I need 3/4 + 1/8 for the recipe"), "3/4 + 1/8");
});

test("function examples in other notations become ->", () => {
  const examples = (request: string) =>
    read(request, SYNTH_READER)?.canonical ?? null;
  assertEquals(examples("[1,2] => 3; [5,5] => 10"), "[1,2] -> 3 ; [5,5] -> 10");
  assertEquals(
    examples("[1, 2] gives 2 and [7, 3] gives 7"),
    "[1,2] -> 2 ; [7,3] -> 7",
  );
  assertEquals(
    examples("h([2,3]) = 6, h([4,1]) = 4"),
    "[2,3] -> 6 ; [4,1] -> 4",
  );
  assertEquals(examples("[9] into 81"), "[9] -> 81");
  // A comma after the last example is not a separator.
  assertEquals(
    examples("k([5]) = 25, k([3]) = 9, so what is k?"),
    "[5] -> 25 ; [3] -> 9",
  );
  // Prose stays out of scope.
  assertEquals(examples("the max of 1, 2 and 3 is 3"), null);
});

test("a new purpose is a rule set plus a reader, passed as a tool parser", () => {
  // e.g. a developer's own tool that takes a percentage.
  const PERCENT_WORDS: RuleSet = {
    purpose: "percentages",
    rules: [
      pattern(
        "n percent",
        [(p) => /^\d+$/.test(p.text), "percent"],
        ([n]) => `${n}%`,
      ),
    ],
  };
  const PERCENT: Reader<number> = {
    purpose: "a percentage",
    ruleSets: [ARITHMETIC_RULE_SETS[0], PERCENT_WORDS],
    accept: (text) => (/^\d+%$/.test(text) ? Number(text.slice(0, -1)) : null),
  };
  const parse = readerParser("percent", PERCENT);
  const call = parse("set the volume to sixty percent please")!;
  assertEquals(call.input, { percent: "60%" });
  assertEquals(call.arguments[0].text, "sixty percent");
});
