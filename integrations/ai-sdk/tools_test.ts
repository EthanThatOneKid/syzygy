import { test } from "bun:test";
import { generateText, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { type CodeRunner, Engine } from "../../mod.ts";
import { assert, assertEquals } from "../../tests/assert.ts";
import {
  type ExactMathOutput,
  type SearchCorpusOutput,
  type SynthesizeFunctionOutput,
  syzygyTools,
  type VerifiedCodeOutput,
} from "./mod.ts";

const DOCS = [
  {
    id: "keeper.md",
    text:
      "The keeper of the lighthouse reads the chart every morning and writes the depth of the water " +
      "in a leather book. The keeper of the lighthouse reads the weather every evening.",
  },
  {
    id: "code.md",
    text: 'A palindrome check:\n\n```js\nfunction isPalindrome(s) {\n  return s === [...s].reverse().join("");\n}\n```\n',
  },
];
const engine = Engine.fromDocuments(DOCS);
const options = { toolCallId: "call-1", messages: [], context: {} };

/** Call a tool's execute directly. Ours never stream, so the result is the output. */
async function run<O>(t: { execute?: unknown }, input: unknown): Promise<O> {
  return await (
    t.execute as (input: unknown, opts: typeof options) => O | Promise<O>
  )(input, options);
}

/** Call a tool's toModelOutput directly. */
async function modelView(
  t: { toModelOutput?: unknown },
  input: unknown,
  output: unknown,
): Promise<unknown> {
  const fn = t.toModelOutput as (o: {
    toolCallId: string;
    input: unknown;
    output: unknown;
  }) => unknown;
  return await fn({ toolCallId: "call-1", input, output });
}

/** Passes a candidate when its code mentions `reverse`; no subprocess. */
const fakeRunner: CodeRunner = (candidate) =>
  Promise.resolve({ passed: candidate.code.includes("reverse"), output: "" });

test("searchCorpus returns spans, and the model sees exact citations", async () => {
  const { searchCorpus } = syzygyTools(engine);
  const input = { prompt: "the keeper of the lighthouse reads" };
  const output = await run<SearchCorpusOutput>(searchCorpus, input);
  assert(!output.refused, "expected coverage");
  assert(output.text.length > 0);
  assert(output.spans.length > 0);

  const modelOutput = await modelView(searchCorpus, input, output);
  assertEquals((modelOutput as { type: string }).type, "json");
  const value = (
    modelOutput as {
      value: { text: string; citations: Record<string, unknown>[] };
    }
  ).value;
  assertEquals(value.text, output.text);
  assertEquals(value.citations.length, output.spans.length);
  for (const c of value.citations) {
    assertEquals(Object.keys(c).sort(), [
      "document",
      "end",
      "quote",
      "start",
      "store",
    ]);
    const doc = DOCS.find((d) => d.id === c.document)!;
    assertEquals(doc.text.slice(c.start as number, c.end as number), c.quote);
  }
});

test("searchCorpus refuses as a result, not an exception", async () => {
  const { searchCorpus } = syzygyTools(engine);
  const input = { prompt: "quantum chromodynamics predicts" };
  const output = await run<SearchCorpusOutput>(searchCorpus, input);
  assertEquals(output, { refused: true, reason: "insufficient-coverage" });
  const modelOutput = await modelView(searchCorpus, input, output);
  assertEquals(modelOutput, {
    type: "json",
    value: { refused: true, reason: "insufficient-coverage" },
  });
});

test("searchCorpus caps maxTokens at the configured limit", async () => {
  const { searchCorpus } = syzygyTools(engine, { maxTokens: 3 });
  const output = await run<SearchCorpusOutput>(searchCorpus, {
    prompt: "the keeper of the lighthouse",
    maxTokens: 500,
  });
  assert(!output.refused, "expected coverage");
  assert(
    output.spans.length === 1,
    `expected one capped span, got ${output.spans.length}`,
  );
});

test("exactMath is exact and reports errors as results", async () => {
  const { exactMath } = syzygyTools(engine);
  assertEquals(
    await run<ExactMathOutput>(exactMath, { expression: "2/3 + 5/7" }),
    {
      expression: "2/3 + 5/7",
      exact: "29/21",
      decimal: 29 / 21,
    },
  );
  assertEquals(await run<ExactMathOutput>(exactMath, { expression: "1/0" }), {
    error: "division by zero",
  });
});

test("synthesizeFunction finds, refuses, and rejects bad input", async () => {
  const { synthesizeFunction } = syzygyTools(engine);
  const found = await run<SynthesizeFunctionOutput>(synthesizeFunction, {
    examples: "[1,2,3] -> 14; [4,5] -> 41",
  });
  assert("program" in found, "expected a program");
  assertEquals(found.program, "sum(e * e)");
  assertEquals(
    await run<SynthesizeFunctionOutput>(synthesizeFunction, {
      examples: "[1] -> 7; [1] -> 8",
    }),
    {
      refused: true,
      reason: "no-fit",
    },
  );
  assertEquals(
    await run<SynthesizeFunctionOutput>(synthesizeFunction, {
      examples: "[1,2,3] -> 3; [7,7] -> 2",
    }),
    {
      refused: true,
      reason: "ambiguous",
      probe: [-3],
      alternatives: [
        { program: "length", output: 1 },
        { program: "count of positive e", output: 0 },
      ],
    },
  );
  const bad = await run<SynthesizeFunctionOutput>(synthesizeFunction, {
    examples: "one two three",
  });
  assert("error" in bad, "expected a parse error");
});

test("verifiedCode is opt-in", () => {
  assert(
    !("verifiedCode" in syzygyTools(engine)),
    "verifiedCode should be off by default",
  );
  assert(
    "verifiedCode" in syzygyTools(engine, { code: true }),
    "verifiedCode should be on",
  );
});

test("verifiedCode returns passing code with its source, or refuses", async () => {
  const { verifiedCode } = syzygyTools(engine, {
    code: true,
    codeRunner: fakeRunner,
  });
  const input = {
    query: "palindrome",
    tests: [{ call: "isPalindrome('aba')", expected: true }],
  };
  const output = await run<VerifiedCodeOutput>(verifiedCode, input);
  assert(!output.refused, "expected a passing candidate");
  assertEquals(output.source.document, "code.md");
  const code = DOCS[1].text;
  assert(
    code.slice(output.source.start, output.source.end).includes(output.code),
    "source offsets",
  );

  const modelOutput = await modelView(verifiedCode, input, output);
  const value = (
    modelOutput as { value: { citation: { document: string; quote: string } } }
  ).value;
  assertEquals(value.citation.document, "code.md");
  assertEquals(value.citation.quote, output.code);

  const failing: CodeRunner = () =>
    Promise.resolve({ passed: false, output: "" });
  const none = syzygyTools(engine, {
    code: true,
    codeRunner: failing,
  }).verifiedCode;
  assertEquals(await run<VerifiedCodeOutput>(none, input), {
    refused: true,
    reason: "no-pass",
  });
  assertEquals(
    await run<VerifiedCodeOutput>(none, { query: "zzz", tests: input.tests }),
    {
      refused: true,
      reason: "no-candidates",
    },
  );
});

test("in generateText, the model gets citations and the app gets the full result", async () => {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const model = new MockLanguageModelV4({
    doGenerate: [
      {
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "searchCorpus",
            input: JSON.stringify({
              prompt: "the keeper of the lighthouse reads",
            }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      },
      {
        content: [
          {
            type: "text",
            text: "The keeper reads the chart every morning [keeper.md].",
          },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      },
    ],
  });

  const result = await generateText({
    model,
    tools: syzygyTools(engine),
    stopWhen: isStepCount(3),
    prompt: "What does the lighthouse keeper read? Cite the source.",
  });

  // The app sees the full result, head scores included.
  const appOutput = result.steps[0].toolResults[0].output as {
    spans: { heads: unknown }[];
  };
  assert(
    appOutput.spans[0].heads !== undefined,
    "app output should keep head scores",
  );

  // The model's second call sees only text and citations.
  const secondPrompt = model.doGenerateCalls[1].prompt;
  const toolMessage = secondPrompt.find((m) => m.role === "tool")!;
  const part = (
    toolMessage.content as {
      type: string;
      output: { type: string; value: Record<string, unknown> };
    }[]
  ).find((p) => p.type === "tool-result")!;
  assertEquals(part.output.type, "json");
  assertEquals(Object.keys(part.output.value).sort(), ["citations", "text"]);
  assertEquals(
    result.text,
    "The keeper reads the chart every morning [keeper.md].",
  );
});
