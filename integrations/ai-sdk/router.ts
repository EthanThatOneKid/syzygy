/**
 * Zero-weights tool routing for the syzygy model: pick one of the tools a
 * developer passed in and fill its arguments from spans of the request.
 *
 * 1. Parsers: a tool with a parser (built in for syzygy's own exactMath and
 *    synthesizeFunction, or passed as `toolParsers`) runs it on the request.
 *    The longest parse wins.
 * 2. Schema: every other tool is scored by the keywords it shares with the
 *    request (name, description, property names, enum and example values),
 *    and its arguments are filled by type from the request.
 * 3. A tool is called only when every required argument is filled.
 *
 * Every argument records the [start, end) characters of the request it came
 * from. See experiments/tool-router for how far this gets on real wording.
 */
import type {
  JSONSchema7,
  LanguageModelV4FunctionTool,
} from "@ai-sdk/provider";
import { type Engine, keywords, tokenize } from "../../mod.ts";
import {
  normalizedKeywords,
  normalizeWord,
  pickEnums,
  toolAliases,
} from "./matching.ts";
import { readerParser } from "./rewrite.ts";
import { MATH_READER, SYNTH_READER } from "./rules.ts";

/** A filled argument and where it came from in the request. */
export type ArgumentSpan = {
  name: string;
  start: number;
  end: number;
  text: string;
};

export type ParsedCall = {
  input: Record<string, unknown>;
  arguments: ArgumentSpan[];
};

/** Turns a request into a tool's input, or null when it doesn't apply. */
export type ToolParser = (request: string) => ParsedCall | null;

export type RoutedCall = ParsedCall & {
  toolName: string;
  method: "parser" | "schema" | "coverage";
  score: number;
};

export type RouteOptions = {
  toolParsers?: Record<string, ToolParser>;
  /** Restrict the choice to one tool (toolChoice { type: "tool" }). */
  onlyTool?: string;
  engine: Engine;
};

/** Parsers for syzygy's own tools (integrations/ai-sdk/tools.ts). */
export const BUILT_IN_PARSERS: Record<string, ToolParser> = {
  exactMath: readerParser("expression", MATH_READER),
  synthesizeFunction: readerParser("examples", SYNTH_READER),
};

export function routeToolCall(
  request: string,
  tools: LanguageModelV4FunctionTool[],
  options: RouteOptions,
): RoutedCall | null {
  const candidates = options.onlyTool
    ? tools.filter((t) => t.name === options.onlyTool)
    : tools;
  const parsers = { ...BUILT_IN_PARSERS, ...options.toolParsers };

  // 1. Parsers: the longest parse wins.
  let best: RoutedCall | null = null;
  for (const tool of candidates) {
    const parse = parsers[tool.name];
    const parsed = parse?.(request);
    if (!parsed) continue;
    const length = parsed.arguments.reduce(
      (sum, a) => sum + a.end - a.start,
      0,
    );
    if (!best || length > best.score) {
      best = {
        toolName: tool.name,
        method: "parser",
        score: length,
        ...parsed,
      };
    }
  }
  if (best) return best;

  // 2. Schema: most shared keywords first; all required arguments filled.
  const requestWords = normalizedKeywords(request);
  const scored = candidates
    .filter((tool) => !parsers[tool.name])
    .map((tool) => ({
      tool,
      score: shared(requestWords, toolVocabulary(tool)),
    }))
    .filter(({ score }) => score > 0 || options.onlyTool)
    .sort((a, b) => b.score - a.score);
  for (const { tool, score } of scored) {
    const filled = fillFromSchema(request, tool, options.engine);
    if (filled)
      return {
        toolName: tool.name,
        method: filled.method,
        score,
        ...filled.call,
      };
  }
  return null;
}

/** Fill a tool's input from its JSON schema, by type. */
function fillFromSchema(
  request: string,
  tool: LanguageModelV4FunctionTool,
  engine: Engine,
): { call: ParsedCall; method: RoutedCall["method"] } | null {
  const schema = tool.inputSchema as JSONSchema7;
  const properties = Object.entries(schema.properties ?? {}) as [
    string,
    JSONSchema7,
  ][];
  const required = new Set<string>(schema.required ?? []);
  const used: [number, number][] = [];
  const input: Record<string, unknown> = {};
  const args: ArgumentSpan[] = [];
  let method: RoutedCall["method"] = "schema";

  const take = (name: string, start: number, end: number, value: unknown) => {
    used.push([start, end]);
    input[name] = value;
    args.push({ name, start, end, text: request.slice(start, end) });
  };
  const free = (start: number, end: number) =>
    used.every(([s, e]) => end <= s || start >= e);
  const firstFree = (pattern: RegExp) => {
    for (const m of request.matchAll(pattern)) {
      const start = m.index!;
      if (free(start, start + m[0].length)) return m;
    }
    return null;
  };

  // Enum values are picked together, so cue words can tell "from" from "to".
  const enumPicks = pickEnums(request, properties, toolAliases(tool));

  // Typed values first (they are unambiguous), free text last.
  const freeText: [string, JSONSchema7][] = [];
  for (const [name, prop] of properties) {
    // A nullable type such as ["string", "null"] is filled as its non-null type.
    const type = Array.isArray(prop.type)
      ? prop.type.find((t: string) => t !== "null")
      : prop.type;
    // An optional argument is filled only from strong evidence (an enum value);
    // any stray number would otherwise land in, say, an optional limit.
    if (!required.has(name) && !Array.isArray(prop.enum)) continue;
    if (Array.isArray(prop.enum)) {
      const pick = enumPicks.get(name);
      if (pick) take(name, pick.start, pick.end, pick.value);
    } else if (type === "number" || type === "integer") {
      // A whole number, not part of one: no "5" from "3.5" and no "-19" from
      // "COVID-19". A sign counts only when no word comes right before it.
      const m = firstFree(
        type === "integer"
          ? /(?<![\w.]|\w-)(?:(?<!\w)-)?\d+(?!\w|\.\d)/g
          : /(?<![\w.]|\w-)(?:(?<!\w)-)?(?:\d+(?:\.\d+)?|\.\d+)(?!\w|\.\d)/g,
      );
      if (m) take(name, m.index!, m.index! + m[0].length, Number(m[0]));
    } else if (type === "boolean") {
      const m = firstFree(/\b(true|false|yes|no)\b/gi);
      if (m)
        take(
          name,
          m.index!,
          m.index! + m[0].length,
          /^(true|yes)$/i.test(m[0]),
        );
    } else if (type === "array" && isNumberArray(prop)) {
      const m = firstFree(/\[([^\]]*)\]/g);
      // "[]" is an empty list, and a trailing comma adds nothing.
      const numbers = m?.[1]
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n !== "")
        .map(Number);
      if (m && numbers && !numbers.some(Number.isNaN))
        take(name, m.index!, m.index! + m[0].length, numbers);
    } else if (type === "string" && prop.pattern) {
      const re = new RegExp(`^(?:${prop.pattern})$`);
      const span = longestSpan(request, name, (text) => re.test(text), free);
      if (span)
        take(
          name,
          span.arguments[0].start,
          span.arguments[0].end,
          span.arguments[0].text,
        );
    } else if (type === "string") {
      freeText.push([name, prop]);
    }
  }

  // Free text: a quoted string, else the longest run of the request that
  // isn't the tool's own vocabulary. syzygy's own searchCorpus takes the
  // longest span the corpus covers instead.
  const vocabulary = toolVocabulary(tool);
  for (const [name] of freeText) {
    if (!required.has(name)) continue;
    // A single quote opens only after a non-word character, so the
    // apostrophes in "Bob's" and "don't" are not quotes.
    const quoted = firstFree(/"([^"]+)"|(?<!\w)'([^']+)'(?!\w)|`([^`]+)`/g);
    if (quoted) {
      const inner = quoted[1] ?? quoted[2] ?? quoted[3];
      const start = quoted.index! + 1;
      take(name, start, start + inner.length, inner);
      continue;
    }
    if (tool.name === "searchCorpus") {
      // syzygy's own search only works on text the corpus covers, so a span
      // it doesn't cover is never a useful argument.
      const covered = coveredSpan(request, engine, free);
      if (covered) {
        method = "coverage";
        take(
          name,
          covered[0],
          covered[1],
          request.slice(covered[0], covered[1]),
        );
      }
      continue;
    }
    const run = leftoverRun(request, vocabulary, free);
    if (run) take(name, run[0], run[1], request.slice(run[0], run[1]));
  }

  for (const name of required) if (!(name in input)) return null;
  return { call: { input, arguments: args }, method };
}

/** Longest token-aligned span of the request that `accept` takes. */
function longestSpan(
  request: string,
  name: string,
  accept: (text: string) => boolean,
  free: (start: number, end: number) => boolean = () => true,
): ParsedCall | null {
  const tokens = tokenize(request);
  let best: ArgumentSpan | null = null;
  for (let i = 0; i < tokens.length; i++) {
    // At most 64 tokens: patterns describe ids and codes, not paragraphs, and
    // the bound keeps a long request from taking cubic time.
    for (let j = Math.min(tokens.length, i + 64) - 1; j >= i; j--) {
      const start = tokens[i].start;
      const end = tokens[j].end;
      if (best && end - start <= best.end - best.start) break;
      const text = request.slice(start, end);
      if (free(start, end) && accept(text)) best = { name, start, end, text };
    }
  }
  return best ? { input: { [name]: best.text }, arguments: [best] } : null;
}

/** Longest span of two or more tokens (the engine's default minMatch) in the corpus. */
function coveredSpan(
  request: string,
  engine: Engine,
  free: (start: number, end: number) => boolean,
): [number, number] | null {
  const tokens = tokenize(request);
  let best: [number, number] | null = null;
  for (let i = 0; i < tokens.length; i++) {
    for (let j = i + 1; j < tokens.length; j++) {
      const values = tokens.slice(i, j + 1).map((t) => t.value);
      if (!engine.stores.some((store) => store.count(values) > 0)) break;
      const span: [number, number] = [tokens[i].start, tokens[j].end];
      // A search prompt needs a real word; "1]" occurs in code but says nothing.
      const hasWord = values.some(
        (v) => /[a-z]/.test(v) && keywords(v).size > 0,
      );
      if (
        hasWord &&
        free(...span) &&
        (!best || span[1] - span[0] > best[1] - best[0])
      ) {
        best = span;
      }
    }
  }
  return best;
}

/** Longest run of tokens outside the tool's vocabulary, trimmed of stopwords. */
function leftoverRun(
  request: string,
  vocabulary: Set<string>,
  free: (start: number, end: number) => boolean,
): [number, number] | null {
  const tokens = tokenize(request);
  const content = (t: { value: string }) => keywords(t.value).size > 0;
  let best: [number, number] | null = null;
  let i = 0;
  while (i < tokens.length) {
    if (
      vocabulary.has(normalizeWord(tokens[i].value)) ||
      !free(tokens[i].start, tokens[i].end)
    ) {
      i++;
      continue;
    }
    let j = i;
    while (
      j + 1 < tokens.length &&
      !vocabulary.has(normalizeWord(tokens[j + 1].value)) &&
      free(tokens[j + 1].start, tokens[j + 1].end)
    ) {
      j++;
    }
    let [a, b] = [i, j];
    while (a <= b && !content(tokens[a])) a++;
    while (b >= a && !content(tokens[b])) b--;
    if (a <= b) {
      const span: [number, number] = [tokens[a].start, tokens[b].end];
      if (!best || span[1] - span[0] > best[1] - best[0]) best = span;
    }
    i = j + 1;
  }
  return best;
}

/** Keywords a tool is known by: name parts, description, properties, values. */
export function toolVocabulary(tool: LanguageModelV4FunctionTool): Set<string> {
  const schema = tool.inputSchema as JSONSchema7;
  const parts = [splitIdentifier(tool.name), tool.description ?? ""];
  for (const [name, prop] of Object.entries(schema.properties ?? {}) as [
    string,
    JSONSchema7,
  ][]) {
    parts.push(splitIdentifier(name), prop.description ?? "");
    if (Array.isArray(prop.enum)) parts.push(prop.enum.join(" "));
  }
  for (const example of tool.inputExamples ?? []) {
    for (const value of Object.values(example.input))
      if (typeof value === "string") parts.push(value);
  }
  for (const [alias, value] of Object.entries(toolAliases(tool)))
    parts.push(alias, value);
  return normalizedKeywords(parts.join(" "));
}

function splitIdentifier(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
}

function isNumberArray(prop: JSONSchema7): boolean {
  const items = prop.items as JSONSchema7 | undefined;
  return !!items && (items.type === "number" || items.type === "integer");
}

function shared(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const word of a) if (b.has(word)) n++;
  return n;
}
