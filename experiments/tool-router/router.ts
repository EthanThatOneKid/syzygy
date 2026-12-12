/**
 * A zero-weights tool router: picks a tool and its arguments for a request
 * without any trained model.
 *
 * 1. Parser tools (exactMath, synthesizeFunction): try every span of the
 *    request against the tool's own parser. The span that parses is the
 *    argument; the longest parse across tools wins.
 * 2. Example tools (convertUnits, searchCorpus): a tool is considered only if
 *    the request shares a keyword with its description or examples. Its
 *    argument slots are filled from an example template, or failing that by
 *    type (a number, a known unit, a span the corpus covers).
 * 3. Nothing fits: refuse.
 *
 * Every argument records the [start, end) characters of the request it came
 * from. After a call, the tool's result is added to the engine as a context
 * document with id `tool:<name>`, and the answer is generated from it, so the
 * answer's spans cite the tool call.
 */
import {
  Engine,
  evaluateMath,
  type GenerateResult,
  keywords,
  parseSynthSpec,
  synthesize,
  type SynthExample,
  tokenize,
} from "../../mod.ts";

export type ToolName =
  "exactMath" | "synthesizeFunction" | "convertUnits" | "searchCorpus";

export interface Arg {
  name: string;
  /** Exactly `request.slice(start, end)`. */
  text: string;
  start: number;
  end: number;
  value: unknown;
}

export interface Route {
  tool: ToolName;
  /** How the tool was chosen and its arguments filled. */
  method: "parser" | "template" | "typed" | "coverage";
  args: Arg[];
}

export interface RouterOptions {
  /**
   * Variant B: treat corpus coverage as searchCorpus's parser (try it, like
   * the math and synthesis parsers) instead of gating it on keywords.
   */
  searchByCoverage?: boolean;
}

interface ExampleTool {
  name: ToolName;
  description: string;
  examples: string[];
}

export const EXAMPLE_TOOLS: ExampleTool[] = [
  {
    name: "convertUnits",
    description:
      "Convert an amount between units of length or mass: kilometers, miles, meters, feet, inches, centimeters, kilograms, pounds.",
    examples: [
      "convert {amount} {from} to {to}",
      "how many {to} are in {amount} {from}",
      "{amount} {from} in {to}",
    ],
  },
  {
    name: "searchCorpus",
    description: "Search the corpus of notes and continue from what it says.",
    examples: [
      "what does the corpus say about {query}",
      "search my notes for {query}",
      "tell me about {query}",
      "continue: {query}",
    ],
  },
];

/** Canonical unit -> [meters or kilograms per unit, dimension, spellings]. */
const UNITS: Record<string, [string, "length" | "mass", string[]]> = {
  km: ["1000", "length", ["km", "kilometer", "kilometers"]],
  mi: ["1609.344", "length", ["mi", "mile", "miles"]],
  m: ["1", "length", ["m", "meter", "meters"]],
  ft: ["0.3048", "length", ["ft", "foot", "feet"]],
  in: ["0.0254", "length", ["inch", "inches"]],
  cm: ["0.01", "length", ["cm", "centimeter", "centimeters"]],
  kg: ["1", "mass", ["kg", "kilogram", "kilograms"]],
  lb: ["0.45359237", "mass", ["lb", "lbs", "pound", "pounds"]],
};
const UNIT_BY_SPELLING = new Map<string, string>();
for (const [unit, [, , spellings]] of Object.entries(UNITS)) {
  for (const spelling of spellings) UNIT_BY_SPELLING.set(spelling, unit);
}

export class Router {
  #engine: Engine;
  #options: RouterOptions;

  constructor(engine: Engine, options: RouterOptions = {}) {
    this.#engine = engine;
    this.#options = options;
  }

  route(request: string): Route | null {
    // 1. Parser tools: the longest span any parser accepts wins.
    const parsed = [
      this.#bestSpan(request, "expression", parseMath, "exactMath"),
      this.#bestSpan(request, "examples", parseExamples, "synthesizeFunction"),
      this.#options.searchByCoverage
        ? this.#coveredSpan(request, "coverage")
        : null,
    ].filter((route): route is Route => route !== null);
    // Search coverage is the weakest signal: it only wins if nothing else parsed.
    const strong = parsed.filter((route) => route.tool !== "searchCorpus");
    const pool = strong.length > 0 ? strong : parsed;
    if (pool.length > 0) {
      return pool.reduce((best, route) =>
        argLength(route) > argLength(best) ? route : best,
      );
    }

    // 2. Example tools, most shared keywords first.
    const requestWords = keywords(request);
    const ranked = EXAMPLE_TOOLS.filter(
      (tool) =>
        !(this.#options.searchByCoverage && tool.name === "searchCorpus"),
    )
      .map((tool) => ({ tool, score: overlap(requestWords, toolWords(tool)) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);
    for (const { tool } of ranked) {
      const route =
        this.#fromTemplates(request, tool) ?? this.#byType(request, tool.name);
      if (route) return route;
    }

    // 3. Nothing fits.
    return null;
  }

  /** Run the routed tool and render its result as a sentence. */
  execute(route: Route): { lead: string; result: string } {
    const arg = (name: string) => route.args.find((a) => a.name === name)!;
    switch (route.tool) {
      case "exactMath": {
        const { text } = arg("expression");
        return { lead: text, result: `${text} = ${evaluateMath(text).exact}.` };
      }
      case "synthesizeFunction": {
        const { text, value } = arg("examples");
        const program = synthesize(value as SynthExample[]);
        return {
          lead: text,
          result: program
            ? `${text} is computed by ${program.program}.`
            : `${text} fits no program.`,
        };
      }
      case "convertUnits": {
        const amount = arg("amount");
        const from = arg("from");
        const to = arg("to");
        const [fromFactor, fromDim] = UNITS[from.value as string];
        const [toFactor, toDim] = UNITS[to.value as string];
        const lead = `${amount.text} ${from.text}`;
        if (fromDim !== toDim) {
          return { lead, result: `${lead} cannot be converted to ${to.text}.` };
        }
        const exact = evaluateMath(
          `${amount.text} * ${fromFactor} / ${toFactor}`,
        );
        return { lead, result: `${lead} is ${exact.decimal} ${to.text}.` };
      }
      case "searchCorpus": {
        const { text } = arg("query");
        const found = this.#engine.generate(text, { maxTokens: 40 });
        return { lead: text, result: `${text} ${found.text}` };
      }
    }
  }

  /**
   * Feed the tool's result back as a new source and answer from it. The
   * answer's spans cite `tool:<name>` with character offsets.
   */
  answer(route: Route): { result: string; answer: GenerateResult } {
    const { lead, result } = this.execute(route);
    // Restate the result and stop: without this cap, generation runs past the
    // end of the result and stitches in unrelated corpus text.
    const maxTokens = tokenize(result).length - tokenize(lead).length;
    const answer = this.#engine.generate(lead, {
      maxTokens: Math.max(maxTokens, 1),
      contextDocuments: [{ id: `tool:${route.tool}`, text: result }],
    });
    return { result, answer };
  }

  /** Longest token-aligned span of the request that `accept` parses. */
  #bestSpan(
    request: string,
    name: string,
    accept: (text: string) => unknown,
    tool: ToolName,
  ): Route | null {
    let best: Arg | null = null;
    for (const span of spans(request)) {
      if (best && span.end - span.start <= best.end - best.start) continue;
      const value = accept(span.text);
      if (value !== null) best = { name, ...span, value };
    }
    return best ? { tool, method: "parser", args: [best] } : null;
  }

  /** Longest span of at least three tokens the corpus covers and continues. */
  #coveredSpan(request: string, method: "typed" | "coverage"): Route | null {
    const tokens = tokenize(request);
    const store = this.#engine.stores[0];
    let best: Arg | null = null;
    for (let i = 0; i < tokens.length; i++) {
      for (let j = i + 2; j < tokens.length; j++) {
        if (best && tokens[j].end - tokens[i].start <= best.end - best.start) {
          continue;
        }
        const values = tokens.slice(i, j + 1).map((t) => t.value);
        if (store.count(values) === 0) break; // Longer spans from i miss too.
        const start = tokens[i].start;
        const end = tokens[j].end;
        best = {
          name: "query",
          text: request.slice(start, end),
          start,
          end,
          value: request.slice(start, end),
        };
      }
    }
    if (!best || this.#engine.generate(best.text, { maxTokens: 5 }).refused) {
      return null;
    }
    return { tool: "searchCorpus", method, args: [best] };
  }

  #fromTemplates(request: string, tool: ExampleTool): Route | null {
    for (const example of tool.examples) {
      const match = templateRegex(example).exec(request);
      if (!match?.groups || !match.indices?.groups) continue;
      const args: Arg[] = [];
      for (const [name, text] of Object.entries(match.groups)) {
        const [start, end] = match.indices.groups[name]!;
        args.push({ name, text, start, end, value: null });
      }
      const route = this.#validate(tool.name, args, "template");
      if (route) return route;
    }
    return null;
  }

  #byType(request: string, tool: ToolName): Route | null {
    if (tool === "searchCorpus") return this.#coveredSpan(request, "typed");
    // convertUnits: the first number, the unit right after it, another unit.
    const number = /-?\d+(?:\.\d+)?/d.exec(request);
    if (!number?.indices) return null;
    const units = [...request.matchAll(/[A-Za-z]+/dg)].filter((m) =>
      UNIT_BY_SPELLING.has(m[0].toLowerCase()),
    );
    const from = units.find((m) => m.index! > number.index);
    const to = units.find(
      (m) =>
        from &&
        UNIT_BY_SPELLING.get(m[0].toLowerCase()) !==
          UNIT_BY_SPELLING.get(from[0].toLowerCase()),
    );
    if (!from || !to) return null;
    const arg = (name: string, m: RegExpExecArray | RegExpMatchArray): Arg => ({
      name,
      text: m[0],
      start: m.index!,
      end: m.index! + m[0].length,
      value: null,
    });
    return this.#validate(
      "convertUnits",
      [arg("amount", number), arg("from", from), arg("to", to)],
      "typed",
    );
  }

  /** Type-check slots; returns the route with parsed values, or null. */
  #validate(
    tool: ToolName,
    args: Arg[],
    method: Route["method"],
  ): Route | null {
    for (const arg of args) {
      if (arg.name === "amount") {
        if (!/^-?\d+(?:\.\d+)?$/.test(arg.text)) return null;
        arg.value = Number(arg.text);
      } else if (arg.name === "from" || arg.name === "to") {
        const unit = UNIT_BY_SPELLING.get(arg.text.toLowerCase());
        if (!unit) return null;
        arg.value = unit;
      } else if (arg.name === "query") {
        if (this.#engine.generate(arg.text, { maxTokens: 5 }).refused) {
          return null;
        }
        arg.value = arg.text;
      }
    }
    return { tool, method, args };
  }
}

function parseMath(text: string): string | null {
  if (!/[+\-*/^]/.test(text) || !/\d/.test(text)) return null;
  try {
    return evaluateMath(text).exact;
  } catch {
    return null;
  }
}

function parseExamples(text: string): SynthExample[] | null {
  if (!text.includes("->")) return null;
  try {
    return parseSynthSpec(text);
  } catch {
    return null;
  }
}

/** Every token-aligned span of the request, with character offsets. */
function* spans(
  request: string,
): Generator<{ text: string; start: number; end: number }> {
  const tokens = tokenize(request);
  for (let i = 0; i < tokens.length; i++) {
    for (let j = i; j < tokens.length; j++) {
      const start = tokens[i].start;
      const end = tokens[j].end;
      yield { text: request.slice(start, end), start, end };
    }
  }
}

function templateRegex(template: string): RegExp {
  const source = template
    .split(/(\{\w+\})/)
    .map((part) => {
      const slot = /^\{(\w+)\}$/.exec(part);
      if (slot) return `(?<${slot[1]}>.+?)`;
      return part
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+");
    })
    .join("");
  return new RegExp(`^\\s*${source}\\s*[?.!]*\\s*$`, "id");
}

function toolWords(tool: ExampleTool): Set<string> {
  const text = [tool.description, ...tool.examples]
    .join(" ")
    .replace(/\{\w+\}/g, " ");
  return keywords(text);
}

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared;
}

function argLength(route: Route): number {
  return route.args.reduce((sum, arg) => sum + arg.end - arg.start, 0);
}
