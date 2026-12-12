/**
 * Score the router on the 50-request test set.
 *
 *   bun run experiments/tool-router/run.ts [--verbose]
 *
 * Variant A is the router as designed: parsers first, then example matching
 * gated on shared keywords. Variant B also treats corpus coverage as a parser
 * for searchCorpus, with no keyword gate.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine, evaluateMath } from "../../mod.ts";
import { type Case, CASES, type Wording } from "./cases.ts";
import { type Route, Router, type RouterOptions } from "./router.ts";

const verbose = process.argv.includes("--verbose");
const corpusDir = "examples/corpus";
const documents = await Promise.all(
  (await readdir(corpusDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map(async (entry) => ({
      id: entry.name,
      text: await readFile(join(corpusDir, entry.name), "utf8"),
    })),
);
const engine = Engine.fromDocuments(documents);

interface Outcome {
  wording: Wording;
  toolRight: boolean;
  argsRight: boolean;
  refused: boolean;
  offsetsExact: boolean;
  citesTool: boolean;
}

function argsMatch(c: Case, route: Route): boolean {
  const value = (name: string) =>
    route.args.find((a) => a.name === name)?.value;
  const e = c.expected;
  switch (e.tool) {
    case "exactMath":
      return value("expression") === evaluateMath(e.expression).exact;
    case "synthesizeFunction":
      return JSON.stringify(value("examples")) === JSON.stringify(e.examples);
    case "convertUnits":
      return (
        value("amount") === e.amount &&
        value("from") === e.from &&
        value("to") === e.to
      );
    case "searchCorpus":
      return String(value("query") ?? "")
        .toLowerCase()
        .includes(e.mustInclude);
    case null:
      return false;
  }
}

function run(name: string, options: RouterOptions): void {
  const router = new Router(engine, options);
  const outcomes: Outcome[] = [];
  console.log(`\n## Variant ${name}\n`);
  for (const c of CASES) {
    const route = router.route(c.request);
    const toolRight = (route?.tool ?? null) === c.expected.tool;
    const argsRight = !!route && toolRight && argsMatch(c, route);
    const offsetsExact =
      !route ||
      route.args.every((a) => c.request.slice(a.start, a.end) === a.text);
    let citesTool = false;
    let answerText = "";
    if (route) {
      const { answer } = router.answer(route);
      answerText = answer.text;
      citesTool =
        !answer.refused &&
        answer.spans.every((s) => s.source.document === `tool:${route.tool}`);
    }
    outcomes.push({
      wording: c.wording,
      toolRight,
      argsRight,
      refused: !route,
      offsetsExact,
      citesTool,
    });
    if (verbose || !toolRight || (route && !argsRight)) {
      const mark = toolRight ? (route && !argsRight ? "args✗" : "ok") : "tool✗";
      const args =
        route?.args
          .map((a) => `${a.name}=${JSON.stringify(a.text)}@${a.start}-${a.end}`)
          .join(" ") ?? "";
      console.log(
        `${mark.padEnd(5)} [${c.wording}] ${JSON.stringify(c.request)} → ` +
          `${route ? `${route.tool} (${route.method}) ${args}` : "refused"}` +
          (verbose && answerText ? `\n        answer: ${answerText}` : ""),
      );
    }
  }

  const pct = (n: number, d: number) =>
    `${n}/${d} (${d ? Math.round((100 * n) / d) : 0}%)`;
  const of = (w: Wording) => outcomes.filter((o) => o.wording === w);
  console.log("\n| | Exact wording | Reworded | All in scope |");
  console.log("| --- | --- | --- | --- |");
  const inScope = outcomes.filter((o) => o.wording !== "out-of-scope");
  for (const [label, test] of [
    ["Right tool", (o: Outcome) => o.toolRight],
    ["Right tool and arguments", (o: Outcome) => o.argsRight],
    ["Refused (wrongly)", (o: Outcome) => o.refused],
  ] as const) {
    const row = [of("exact"), of("reworded"), inScope].map((set) =>
      pct(set.filter(test).length, set.length),
    );
    console.log(`| ${label} | ${row.join(" | ")} |`);
  }
  const oos = of("out-of-scope");
  console.log(
    `\nShould refuse: ${pct(oos.filter((o) => o.refused).length, oos.length)} refused.`,
  );
  const routed = outcomes.filter((o) => !o.refused);
  console.log(
    `Argument offsets reproduce the text: ${pct(routed.filter((o) => o.offsetsExact).length, routed.length)}.`,
  );
  console.log(
    `Answer cites only tool:<name>: ${pct(routed.filter((o) => o.citesTool).length, routed.length)}.`,
  );
}

run("A (parsers, then keyword-gated examples)", {});
run("B (A + corpus coverage as a parser for search)", {
  searchByCoverage: true,
});
