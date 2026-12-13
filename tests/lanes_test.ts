import { test } from "bun:test";
import {
  evaluateMath,
  extractCodeCandidates,
  parseSynthSpec,
  synthesize,
  synthesizeOrRefuse,
  verifyCode,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./assert.ts";

test("math lane is exact", () => {
  assertEquals(evaluateMath("2/3 + 5/7").exact, "29/21");
  assertEquals(evaluateMath("(1 + 2) * 3").exact, "9");
  assertEquals(evaluateMath("2^10").exact, "1024");
  assertEquals(evaluateMath("2^3^2").exact, "512");
  assertEquals(evaluateMath("0.1 + 0.2").exact, "3/10");
  assertEquals(evaluateMath("-3 / -4").exact, "3/4");
  assertEquals(evaluateMath("10 / 4").exact, "5/2");
});

test("math lane rejects non-arithmetic", () => {
  assertThrows(() => evaluateMath("sqrt(4)"));
  assertThrows(() => evaluateMath("1 / 0"));
  assertThrows(() => evaluateMath("2 ** 3"));
  assertThrows(() => evaluateMath(""));
  assertThrows(() => evaluateMath("1 +"));
});

test("synth lane verifies against every example", () => {
  const result = synthesize(parseSynthSpec("[1,2,3] -> 14; [4,5] -> 41"));
  assert(result);
  assertEquals(result.program, "sum(e * e)");
  assertEquals(result.examplesChecked, 2);

  const affine = synthesize([
    { input: [1, 2], output: 8 },
    { input: [3], output: 8 },
    { input: [10], output: 22 },
  ]);
  assert(affine);
  assertEquals(affine.program, "2 * sum(e) + 2");
});

test("synth lane refuses when nothing fits", () => {
  assertEquals(
    synthesize([
      { input: [1], output: 100 },
      { input: [2], output: -100 },
      { input: [3], output: 7 },
    ]),
    null,
  );
  assertEquals(synthesize([]), null);
  assertEquals(synthesizeOrRefuse([]), { refused: "no-fit" });
  assertThrows(() => parseSynthSpec("nonsense"));
});

test("synth lane refuses ambiguous examples and names an input that decides", () => {
  // Both inputs sum to 3, so 2 * sum(e) + 1 and -1 * sum(e) + 10 both fit.
  const spec = "[1,2] -> 7; [3] -> 7";
  assertEquals(synthesize(parseSynthSpec(spec)), null);
  const result = synthesizeOrRefuse(parseSynthSpec(spec));
  assert("refused" in result && result.refused === "ambiguous");
  assertEquals(result.probe, [5]);
  assertEquals(result.alternatives, [
    { program: "2 * sum(e) + 1", output: 11 },
    { program: "-1 * sum(e) + 10", output: 5 },
  ]);
  // Answering the probe settles it.
  const settled = synthesizeOrRefuse(parseSynthSpec(`${spec}; [5] -> 11`));
  assert(!("refused" in settled));
  assertEquals(settled.program, "2 * sum(e) + 1");
});

test("synth lane shows the simplest of programs that agree", () => {
  // Composite programs are parenthesized and negative offsets read as subtraction.
  const result = synthesizeOrRefuse(
    parseSynthSpec("[1,5,2] -> 5; [10,3] -> 11; [4] -> -3; [2,9] -> 11"),
  );
  assert(!("refused" in result));
  assertEquals(result.program, "2 * (max(e) - min(e)) - 3");
});

const CODE_DOCS = [
  {
    id: "code.md",
    text: [
      "A first draft of a palindrome check, which is wrong:",
      "",
      "```js",
      "function isPalindrome(s) {",
      "  return s[0] === s[s.length - 1];",
      "}",
      "```",
      "",
      "The corrected palindrome check:",
      "",
      "```js",
      "function isPalindrome(s) {",
      '  return s === [...s].reverse().join("");',
      "}",
      "```",
    ].join("\n"),
  },
];

test("code lane extracts ranked candidates", () => {
  const candidates = extractCodeCandidates(CODE_DOCS, "palindrome");
  assertEquals(candidates.length, 2);
  assert(candidates.every((c) => c.relevance > 0));
  assert(candidates.every((c) => c.source.document === "code.md"));
});

test("code lane chooses by execution and rejects failures", async () => {
  const candidates = extractCodeCandidates(CODE_DOCS, "palindrome");
  const verified = await verifyCode(candidates, [
    { call: "isPalindrome('racecar')", expected: true },
    { call: "isPalindrome('hello')", expected: false },
    { call: "isPalindrome('abca')", expected: false },
  ]);
  assert(verified, "expected a verified candidate");
  assertEquals(verified.testsPassed, 3);
  assertEquals(verified.rejected, 1);
  assert(verified.candidate.code.includes("reverse"));
});

test("code lane refuses when every candidate fails", async () => {
  const candidates = extractCodeCandidates(CODE_DOCS, "palindrome");
  const verified = await verifyCode(candidates, [
    { call: "isPalindrome('racecar')", expected: false },
  ]);
  assertEquals(verified, null);
});

test("subprocess runner strips the inherited environment", async () => {
  process.env.SYZYGY_TEST_SECRET = "hunter2";
  try {
    const candidates = extractCodeCandidates(
      [
        {
          id: "env.md",
          text:
            "Reading the environment, a palindrome of secrets:\n\n" +
            "```js\n" +
            "function isPalindrome(s) {\n" +
            "  return process.env.SYZYGY_TEST_SECRET === undefined;\n" +
            "}\n" +
            "```\n",
        },
      ],
      "palindrome",
    );
    assertEquals(candidates.length, 1);
    const verified = await verifyCode(candidates, [
      { call: "isPalindrome('racecar')", expected: true },
    ]);
    assert(verified, "expected the env-stripped candidate to verify");
  } finally {
    delete process.env.SYZYGY_TEST_SECRET;
  }
});
