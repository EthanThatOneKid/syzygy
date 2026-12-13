/**
 * The tool-calling test sets from experiments/tool-router, run through the
 * syzygy model with generateText. Syzygy's own tools (exactMath,
 * synthesizeFunction, searchCorpus) come from syzygyTools; convertUnits is
 * an ordinary developer tool with an enum schema.
 *
 *   bun run eval.ts [--set original|holdout|multi] [--verbose]
 *
 * "original" is the set from #3, which #6 was tuned on; "holdout" (#7) is
 * never tuned against. "multi" (#13) has requests with several asks, and
 * requests that must not be split. All three run by default.
 */
import { generateText, isStepCount, jsonSchema, tool } from "ai";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine, evaluateMath, parseSynthSpec } from "../../mod.ts";
import {
  type Case,
  CASES,
  type Wording,
} from "../../experiments/tool-router/cases.ts";
import { HOLDOUT } from "../../experiments/tool-router/holdout.ts";
import {
  MULTI,
  type MultiCase,
  type MultiKind,
} from "../../experiments/tool-router/multi.ts";
import { createSyzygy, syzygyTools } from "./mod.ts";

const verbose = process.argv.includes("--verbose");
const setArg = process.argv[process.argv.indexOf("--set") + 1];
const SETS: Record<string, Case[]> = { original: CASES, holdout: HOLDOUT };
const selected = process.argv.includes("--set")
  ? [setArg]
  : [...Object.keys(SETS), "multi"];
const corpus = "../../examples/corpus";
const engine = Engine.fromDocuments(
  await Promise.all(
    (await readdir(corpus, { withFileTypes: true }))
      .filter((e) => e.isFile())
      .map(async (e) => ({
        id: e.name,
        text: await readFile(join(corpus, e.name), "utf8"),
      })),
  ),
);

const UNITS: Record<string, string> = {
  kilometers: "km",
  miles: "mi",
  meters: "m",
  feet: "ft",
  inches: "in",
  centimeters: "cm",
  kilograms: "kg",
  pounds: "lb",
};
const unitEnum = Object.keys(UNITS);
/** Each unit in meters or kilograms, so chained cases get real results. */
const FACTORS: Record<string, number> = {
  kilometers: 1000,
  miles: 1609.344,
  meters: 1,
  feet: 0.3048,
  inches: 0.0254,
  centimeters: 0.01,
  kilograms: 1,
  pounds: 0.45359237,
};
/**
 * Standard unit abbreviations a developer would declare (#10). Written from
 * general knowledge, not from the test sets. "in" is left out on purpose: it
 * is also a cue word.
 */
const UNIT_ALIASES = {
  km: "kilometers",
  mi: "miles",
  m: "meters",
  ft: "feet",
  foot: "feet",
  cm: "centimeters",
  kg: "kilograms",
  kilo: "kilograms",
  lb: "pounds",
  lbs: "pounds",
};

/** Standard ways to ask for a conversion (#12), written for the tool, not from the sets. */
const UNIT_EXAMPLES = [
  "convert {amount} {from} to {to}",
  "how many {to} in {amount} {from}",
  "how many {to} are in {amount} {from}",
  "what is {amount} {from} in {to}",
];

function convertUnitsTool(
  aliases?: Record<string, string>,
  examples?: string[],
) {
  return tool({
    description: "Convert an amount between units of length or mass.",
    inputSchema: jsonSchema<{ amount: number; from: string; to: string }>({
      type: "object",
      properties: {
        amount: { type: "number" },
        from: { type: "string", enum: unitEnum },
        to: { type: "string", enum: unitEnum },
      },
      required: ["amount", "from", "to"],
    }),
    providerOptions: {
      syzygy: {
        // A chained call copies `value` from this tool's result.
        result: "value",
        ...(aliases ? { aliases } : {}),
        ...(examples ? { examples } : {}),
      },
    },
    execute: ({ amount, from, to }) => ({
      value: (amount * FACTORS[from]) / FACTORS[to],
      unit: to,
    }),
  });
}

const CONFIGS = {
  "schema only": { ...syzygyTools(engine), convertUnits: convertUnitsTool() },
  "schema + aliases": {
    ...syzygyTools(engine),
    convertUnits: convertUnitsTool(UNIT_ALIASES),
  },
  "schema + aliases + examples": {
    ...syzygyTools(engine),
    convertUnits: convertUnitsTool(UNIT_ALIASES, UNIT_EXAMPLES),
  },
};
const model = createSyzygy({ engine })();

function argsRight(e: Case["expected"], input: Record<string, unknown>) {
  try {
    switch (e.tool) {
      case "exactMath":
        return (
          evaluateMath(String(input.expression)).exact ===
          evaluateMath(e.expression).exact
        );
      case "synthesizeFunction":
        return (
          JSON.stringify(parseSynthSpec(String(input.examples))) ===
          JSON.stringify(e.examples)
        );
      case "convertUnits":
        return (
          input.amount === e.amount &&
          UNITS[String(input.from)] === e.from &&
          UNITS[String(input.to)] === e.to
        );
      case "searchCorpus":
        return String(input.prompt).toLowerCase().includes(e.mustInclude);
      case null:
        return false;
    }
  } catch {
    return false;
  }
}

type Row = { wording: Wording; tool: boolean; args: boolean; refused: boolean };

async function runSet(
  name: string,
  cases: Case[],
  tools: (typeof CONFIGS)[keyof typeof CONFIGS],
): Promise<void> {
  console.log(`\n## ${name} (${cases.length} requests)\n`);
  const rows: Row[] = [];
  for (const c of cases) {
    const result = await generateText({
      model,
      tools,
      stopWhen: isStepCount(1),
      prompt: c.request,
    });
    // One ask, so a second call is a wrong call.
    const calls = result.steps[0].toolCalls;
    const call = calls[0];
    const toolRight =
      calls.length <= 1 && (call?.toolName ?? null) === c.expected.tool;
    const args =
      !!call &&
      toolRight &&
      argsRight(c.expected, call.input as Record<string, unknown>);
    rows.push({ wording: c.wording, tool: toolRight, args, refused: !call });
    if (verbose || !toolRight || (call && !args)) {
      const mark = toolRight ? (call && !args ? "args✗" : "ok") : "tool✗";
      console.log(
        `${mark.padEnd(5)} [${c.wording}] ${JSON.stringify(c.request)} → ` +
          (call
            ? calls
                .map((k) => `${k.toolName} ${JSON.stringify(k.input)}`)
                .join(" + ")
            : "no call"),
      );
    }
  }

  const pct = (n: number, d: number) =>
    `${n}/${d} (${d ? Math.round((100 * n) / d) : 0}%)`;
  const of = (w: Wording) => rows.filter((r) => r.wording === w);
  const inScope = rows.filter((r) => r.wording !== "out-of-scope");
  console.log(
    "\n| | Exact wording | Reworded | All in scope |\n| --- | --- | --- | --- |",
  );
  for (const [label, ok] of [
    ["Right tool", (r: Row) => r.tool],
    ["Right tool and arguments", (r: Row) => r.args],
    ["No call (in scope)", (r: Row) => r.refused],
    ["Wrong call (in scope)", (r: Row) => !r.refused && !r.args],
  ] as const) {
    const cells = [of("exact"), of("reworded"), inScope].map((set) =>
      pct(set.filter(ok).length, set.length),
    );
    console.log(`| ${label} | ${cells.join(" | ")} |`);
  }
  const oos = of("out-of-scope");
  console.log(
    `\nOut of scope with no call: ${pct(oos.filter((r) => r.refused).length, oos.length)}`,
  );
}

type MultiRow = { kind: MultiKind; outcome: "right" | "fewer" | "wrong" };

/**
 * Each multi-call request runs the whole tool loop. "right": every expected
 * call, in order, and no other. "fewer": every call made is one of the
 * expected calls, in order, but some are missing (a safe fallback). "wrong":
 * any other call.
 */
async function runMulti(
  cases: MultiCase[],
  tools: (typeof CONFIGS)[keyof typeof CONFIGS],
): Promise<MultiRow[]> {
  const rows: MultiRow[] = [];
  for (const c of cases) {
    const result = await generateText({
      model,
      tools,
      stopWhen: isStepCount(c.expected.length + 2),
      prompt: c.request,
    });
    const calls = result.steps.flatMap((s) => s.toolCalls);
    // Match the calls to the expected calls in order, skipping missing ones.
    let next = 0;
    const matched = calls.every((call) => {
      while (next < c.expected.length) {
        const e = c.expected[next++];
        if (
          call.toolName === e.tool &&
          argsRight(e, call.input as Record<string, unknown>)
        )
          return true;
      }
      return false;
    });
    const outcome = !matched
      ? "wrong"
      : calls.length === c.expected.length
        ? "right"
        : "fewer";
    rows.push({ kind: c.kind, outcome });
    if (verbose || outcome !== "right") {
      console.log(
        `${outcome.padEnd(6)} [${c.kind}] ${JSON.stringify(c.request)} → ` +
          (calls.length
            ? calls
                .map((k) => `${k.toolName} ${JSON.stringify(k.input)}`)
                .join(" + ")
            : "no call"),
      );
    }
  }
  return rows;
}

for (const [config, tools] of Object.entries(CONFIGS)) {
  for (const name of selected) {
    if (name === "multi") continue;
    if (!SETS[name])
      throw new Error(`unknown set "${name}"; use original, holdout or multi`);
    await runSet(`${name}, ${config}`, SETS[name], tools);
  }
}

if (selected.includes("multi")) {
  const kinds: MultiKind[] = [
    "parallel",
    "chained",
    "no-split",
    "out-of-scope",
  ];
  console.log(`\n## multi (${MULTI.length} requests)\n`);
  const table: string[] = [];
  for (const [config, tools] of Object.entries(CONFIGS)) {
    const rows = await runMulti(MULTI, tools);
    const cells = kinds.map((kind) => {
      const of = rows.filter((r) => r.kind === kind);
      const n = (o: MultiRow["outcome"]) =>
        of.filter((r) => r.outcome === o).length;
      return `${n("right")}/${of.length} right, ${n("wrong")} wrong`;
    });
    table.push(`| ${config} | ${cells.join(" | ")} |`);
  }
  console.log(
    `\n| | ${kinds.join(" | ")} |\n| --- | --- | --- | --- | --- |\n${table.join("\n")}`,
  );
}
