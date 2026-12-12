/**
 * The tool-calling test sets from experiments/tool-router, run through the
 * syzygy model with generateText. Syzygy's own tools (exactMath,
 * synthesizeFunction, searchCorpus) come from syzygyTools; convertUnits is
 * an ordinary developer tool with an enum schema.
 *
 *   bun run eval.ts [--set original|holdout] [--verbose]
 *
 * "original" is the set from #3, which #6 was tuned on; "holdout" (#7) is
 * never tuned against. Both run by default.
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
import { createSyzygy, syzygyTools } from "./mod.ts";

const verbose = process.argv.includes("--verbose");
const setArg = process.argv[process.argv.indexOf("--set") + 1];
const SETS: Record<string, Case[]> = { original: CASES, holdout: HOLDOUT };
const selected = process.argv.includes("--set") ? [setArg] : Object.keys(SETS);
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
        ...(aliases ? { aliases } : {}),
        ...(examples ? { examples } : {}),
      },
    },
    execute: () => "ok",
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

function argsRight(c: Case, input: Record<string, unknown>): boolean {
  const e = c.expected;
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
    const call = result.steps[0].toolCalls[0];
    const toolRight = (call?.toolName ?? null) === c.expected.tool;
    const args =
      !!call &&
      toolRight &&
      argsRight(c, call.input as Record<string, unknown>);
    rows.push({ wording: c.wording, tool: toolRight, args, refused: !call });
    if (verbose || !toolRight || (call && !args)) {
      const mark = toolRight ? (call && !args ? "args✗" : "ok") : "tool✗";
      console.log(
        `${mark.padEnd(5)} [${c.wording}] ${JSON.stringify(c.request)} → ` +
          (call ? `${call.toolName} ${JSON.stringify(call.input)}` : "no call"),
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

for (const [config, tools] of Object.entries(CONFIGS)) {
  for (const name of selected) {
    if (!SETS[name])
      throw new Error(`unknown set "${name}"; use original or holdout`);
    await runSet(`${name}, ${config}`, SETS[name], tools);
  }
}
