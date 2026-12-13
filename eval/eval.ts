/**
 * The core evaluation harness: known-answer and synthesis benchmarks over the
 * shipped corpus, graded strictly against a committed baseline.
 *
 *   bun run eval              score every suite, exit 1 below the baseline
 *   bun run eval --verbose    also print every case
 *   bun run eval --json       print scores as JSON (for comparing branches)
 *   bun run eval --update     write the current scores to eval/baseline.json
 *
 * Everything is deterministic: greedy decoding (temperature 0), fixed cases,
 * and only examples/corpus and examples/notes.md as data.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  Engine,
  evaluateMath,
  parseSynthSpec,
  type SourceDocument,
  synthesizeOrRefuse,
  tokenize,
  tokenValues,
} from "../mod.ts";

const BASELINE = "eval/baseline.json";
const args = process.argv.slice(2);
const verbose = args.includes("--verbose");

interface CaseResult {
  name: string;
  /** 1 for a pass, 0 for a fail, or a fraction for graded metrics. */
  score: number;
  detail: string;
}

interface SuiteResult {
  suite: string;
  /** Mean case score, from 0 to 1. */
  score: number;
  cases: CaseResult[];
  /** Extra numbers reported but not gated. */
  info?: Record<string, number>;
}

const corpus = await loadDir("examples/corpus");
const notes: SourceDocument = {
  id: "notes.md",
  text: await readFile("examples/notes.md", "utf8"),
};
const engine = Engine.fromDocuments(corpus);

// Known continuations: prompts with one right answer in the corpus.
function continuationSuite(): SuiteResult {
  const cases: [prompt: string, expected: string][] = [
    [
      "The tide comes in over",
      "the dark rocks and lifts the boats in the harbor.",
    ],
    ["The moon pulls the water toward", "the shore and then lets it go again."],
    [
      "A seed knows the season by",
      "the warmth of the soil and the length of the day.",
    ],
    [
      "In the autumn the gardener",
      "turns the soil and covers the rows with leaves",
    ],
    [
      "The gardener feeds the roses",
      "with compost and waters the beans with rain",
    ],
  ];
  const results = cases.map(([prompt, expected]) => {
    const { text } = engine.generate(prompt, { maxTokens: 16 });
    return pass(prompt, text.startsWith(expected), text);
  });

  // Caller context is copied and cited as context, not corpus.
  const prompt = "The lighthouse keeper writes";
  const result = engine.generate(prompt, {
    maxTokens: 16,
    contextDocuments: [notes],
  });
  results.push(
    pass(
      `${prompt} (with context)`,
      result.text.startsWith("the depth of the water in a leather book") &&
        result.spans[0]?.source.store === "context",
      `${result.text} [${result.spans[0]?.source.store}]`,
    ),
  );
  return suite("continuation", results);
}

// The engine must refuse what the corpus does not cover, and only that.
function refusalSuite(): SuiteResult {
  const uncovered = [
    "Quantum chromodynamics predicts",
    "zebra xylophone",
    "what does the lighthouse keeper write?",
    "the", // one token is below minMatch
  ];
  const covered = [
    "The tide comes in over",
    "The keeper of the lighthouse",
    "In the autumn the gardener",
  ];
  return suite("refusal", [
    ...uncovered.map((prompt) => {
      const result = engine.generate(prompt);
      return pass(
        `refuses ${JSON.stringify(prompt)}`,
        result.refused,
        result.text || "(refused)",
      );
    }),
    ...covered.map((prompt) => {
      const result = engine.generate(prompt);
      return pass(
        `answers ${JSON.stringify(prompt)}`,
        !result.refused,
        result.text || "(refused)",
      );
    }),
  ]);
}

// Exact answers, and rejection of anything that is not arithmetic.
function mathSuite(): SuiteResult {
  const exact: [string, string][] = [
    ["2/3 + 5/7", "29/21"],
    ["0.1 + 0.2", "3/10"],
    ["2^10", "1024"],
    ["2^-2", "1/4"],
    ["-(3 - 5) * 4", "8"],
    ["(1/3) * 3", "1"],
    ["1.5 - 2.25", "-3/4"],
  ];
  const rejected = ["1/0", "x + 1", "2 ** 3", "sqrt(4)", "3(4)", "(1 + 2"];
  return suite("math", [
    ...exact.map(([expression, expected]) => {
      let got: string;
      try {
        got = evaluateMath(expression).exact;
      } catch (error) {
        got = `threw: ${(error as Error).message}`;
      }
      return pass(`${expression} = ${expected}`, got === expected, got);
    }),
    ...rejected.map((expression) => {
      try {
        return pass(
          `rejects ${expression}`,
          false,
          evaluateMath(expression).exact,
        );
      } catch (error) {
        return pass(`rejects ${expression}`, true, (error as Error).message);
      }
    }),
  ]);
}

// Examples in, expected program out. The program must also be right on
// held-out inputs it never saw. "no-fit" cases must refuse because nothing
// fits; "ambiguous" cases must refuse because fitting programs disagree,
// and the suggested probe input must actually tell the two apart.
function synthesisSuite(): SuiteResult {
  const cases: {
    spec: string;
    program: string | "no-fit" | "ambiguous";
    heldOut?: [number[], number][];
  }[] = [
    {
      spec: "[1,2,3] -> 14; [4,5] -> 41",
      program: "sum(e * e)",
      heldOut: [[[2, 3], 13]],
    },
    {
      spec: "[1,2,3] -> 6; [4,5] -> 9",
      program: "sum(e)",
      heldOut: [[[10], 10]],
    },
    {
      spec: "[3,1,2] -> 3; [5,9] -> 9",
      program: "max(e)",
      heldOut: [[[-4, -7], -4]],
    },
    {
      spec: "[1,2,3] -> 3; [7,7] -> 2; [-1] -> 1",
      program: "length",
      heldOut: [[[], 0]],
    },
    {
      spec: "[1,5,2] -> 4; [10,3] -> 7",
      program: "max(e) - min(e)",
      heldOut: [[[6, 6], 0]],
    },
    {
      spec: "[2,3,4] -> 6; [1,8] -> 8",
      program: "sum of even e",
      heldOut: [[[5, 6, 7], 6]],
    },
    {
      spec: "[2,3] -> 6; [1,4,5] -> 20",
      program: "product(e)",
      heldOut: [[[2, 2, 2], 8]],
    },
    {
      spec: "[1,2,3] -> 4; [10,20] -> 30",
      program: "first + last",
      heldOut: [[[7, 0, 1], 8]],
    },
    {
      spec: "[1,-2,3] -> 2; [-1,-1] -> 0",
      program: "count of positive e",
      heldOut: [[[5], 1]],
    },
    {
      spec: "[1,2,3] -> 13; [4] -> 9; [] -> 1",
      program: "2 * sum(e) + 1",
      heldOut: [[[5], 11]],
    },
    {
      spec: "[1,2] -> 5; [4,1] -> 11; [0] -> -1; [3,5] -> 14",
      program: "3 * max(e) - 1",
      heldOut: [[[2, 7], 20]],
    },
    {
      spec: "[1,2] -> 7; [4] -> 9; [2,5] -> 15",
      program: "2 * sum(e) + 1",
      heldOut: [[[5], 11]],
    },
    // Both inputs sum to 3, so 2 * sum(e) + 1 and -1 * sum(e) + 10 both fit.
    { spec: "[1,2] -> 7; [3] -> 7", program: "ambiguous" },
    // -2 * (max(e) - min(e)) + 9 fits as well as 2 * sum(e) + 1.
    { spec: "[1,2] -> 7; [4] -> 9", program: "ambiguous" },
    // 3 * max(e) - 1, 3 * product(e) - 1 and 3 * (sum of even e) - 1 all fit.
    { spec: "[1,2] -> 5; [4,1] -> 11; [0] -> -1", program: "ambiguous" },
    // All inputs positive: length and count of positive e agree on them.
    { spec: "[1,2,3] -> 3; [7,7] -> 2", program: "ambiguous" },
    { spec: "[1,2] -> 100; [1,2] -> 101", program: "no-fit" },
    { spec: "[1] -> 1000; [2] -> 7; [3] -> 0", program: "no-fit" },
  ];
  return suite(
    "synthesis",
    cases.map(({ spec, program, heldOut = [] }) => {
      const examples = parseSynthSpec(spec);
      const result = synthesizeOrRefuse(examples);
      const label = `${spec} => ${program}`;
      if (program === "no-fit" || program === "ambiguous") {
        if (!("refused" in result)) return pass(label, false, result.program);
        if (result.refused !== program)
          return pass(label, false, result.refused);
        if (result.refused === "no-fit") return pass(label, true, "no-fit");
        const [first, second] = result.alternatives;
        return pass(
          label,
          first.output !== second.output,
          `[${result.probe}]: ${first.program} = ${first.output}, ${second.program} = ${second.output}`,
        );
      }
      if ("refused" in result) return pass(label, false, result.refused);
      // The code string is the library's own, not corpus text.
      const run = new Function(`return ${result.code}`)() as (
        xs: number[],
      ) => number;
      const checks = [
        ...examples.map((e): [number[], number] => [e.input, e.output]),
        ...heldOut,
      ];
      const ok =
        result.program === program &&
        checks.every(([input, output]) => run(input) === output);
      return pass(label, ok, result.program);
    }),
  );
}

/**
 * Source agreement, the continuation quality metric. Each prompt is the
 * first 5 tokens of a sentence in the prose documents; the reference is
 * the 20 tokens that follow it in the source. A case scores the share of
 * the reference that greedy decoding reproduces before it first diverges.
 */
function agreementSuite(): SuiteResult {
  const promptTokens = 5;
  const referenceTokens = 20;
  const results: CaseResult[] = [];
  let seams = 0;
  let contiguousSeams = 0;
  let spanCount = 0;
  let provenanceOk = 0;

  for (const doc of corpus.filter((d) => d.id !== "code.md")) {
    const tokens = tokenize(doc.text);
    for (let i = 0; i + promptTokens < tokens.length; i++) {
      const sentenceStart =
        i > 0 && [".", "!", "?"].includes(tokens[i - 1].value);
      if (!sentenceStart) continue;
      const prompt = doc.text.slice(
        tokens[i].start,
        tokens[i + promptTokens - 1].end,
      );
      const reference = tokens
        .slice(i + promptTokens, i + promptTokens + referenceTokens)
        .map((t) => t.value);
      const result = engine.generate(prompt, { maxTokens: referenceTokens });
      const output = tokenValues(result.text);
      let agreed = 0;
      while (agreed < reference.length && output[agreed] === reference[agreed])
        agreed++;
      results.push({
        name: `${doc.id}: ${prompt.replace(/\s+/g, " ")}`,
        score: agreed / reference.length,
        detail: `${agreed}/${reference.length} tokens: ${result.text}`,
      });

      spanCount += result.spans.length;
      for (const [k, span] of result.spans.entries()) {
        const source = corpus.find((d) => d.id === span.source.document);
        if (
          source?.text.slice(span.source.start, span.source.end) === span.quote
        )
          provenanceOk++;
        const previous = result.spans[k - 1]?.source;
        if (!previous) continue;
        seams++;
        const gap = source?.text.slice(previous.end, span.source.start);
        if (
          previous.document === span.source.document &&
          gap !== undefined &&
          /^\s*$/.test(gap)
        ) {
          contiguousSeams++;
        }
      }
    }
  }

  const result = suite("agreement", results);
  result.info = {
    exact: results.filter((r) => r.score === 1).length / results.length,
    contiguousSeams: seams === 0 ? 1 : contiguousSeams / seams,
    spansPerCase: spanCount / results.length,
    provenance: spanCount === 0 ? 1 : provenanceOk / spanCount,
  };
  // Provenance is not optional: a broken citation fails the suite.
  if (result.info.provenance !== 1) result.score = 0;
  return result;
}

function pass(name: string, ok: boolean, detail: string): CaseResult {
  return { name, score: ok ? 1 : 0, detail };
}

function suite(name: string, cases: CaseResult[]): SuiteResult {
  const score = cases.reduce((sum, c) => sum + c.score, 0) / cases.length;
  return { suite: name, score, cases };
}

async function loadDir(dir: string): Promise<SourceDocument[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const names = entries.filter((e) => e.isFile()).map((e) => e.name);
  names.sort();
  return Promise.all(
    names.map(async (name) => ({
      id: name,
      text: await readFile(join(dir, name), "utf8"),
    })),
  );
}

const round = (n: number) => Math.round(n * 10000) / 10000;

const results = [
  continuationSuite(),
  refusalSuite(),
  mathSuite(),
  synthesisSuite(),
  agreementSuite(),
];
const scores = Object.fromEntries(
  results.map((r) => [r.suite, round(r.score)]),
);

if (args.includes("--update")) {
  await writeFile(BASELINE, JSON.stringify(scores, null, 2) + "\n");
  console.log(`wrote ${BASELINE}`);
}

const baseline = JSON.parse(await readFile(BASELINE, "utf8")) as Record<
  string,
  number
>;

if (args.includes("--json")) {
  console.log(
    JSON.stringify(
      { scores, baseline, info: { agreement: results[4].info } },
      null,
      2,
    ),
  );
}

let failed = false;
for (const r of results) {
  const passed = r.cases.filter((c) => c.score === 1).length;
  const floor = baseline[r.suite];
  const below = floor === undefined || round(r.score) < floor;
  if (below) failed = true;
  if (args.includes("--json")) continue;
  console.log(
    `${below ? "FAIL" : "ok  "} ${r.suite.padEnd(13)} ${round(r.score).toFixed(4)}` +
      `  baseline ${floor === undefined ? "missing" : floor.toFixed(4)}` +
      `  (${passed}/${r.cases.length} cases exact)`,
  );
  if (r.info) {
    console.log(
      "     " +
        Object.entries(r.info)
          .map(([k, v]) => `${k} ${round(v)}`)
          .join(", "),
    );
  }
  for (const c of r.cases) {
    if (verbose || (c.score < 1 && r.suite !== "agreement")) {
      console.log(
        `     ${c.score === 1 ? "ok" : c.score.toFixed(2)}  ${c.name} | ${c.detail}`,
      );
    }
  }
}

if (failed) {
  console.error(
    "\nA suite scored below eval/baseline.json. Fix the regression, or run",
  );
  console.error(
    "`bun run eval --update` if the change is an intended improvement.",
  );
  process.exit(1);
}
