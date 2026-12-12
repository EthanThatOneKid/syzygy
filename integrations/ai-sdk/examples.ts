/**
 * Routing by example requests (#12): syzygy's own longest-match method,
 * applied to choosing a tool.
 *
 * A tool lists requests it answers, with blanks for its arguments:
 * `providerOptions: { syzygy: { examples: ["convert {amount} {from} to {to}"] } }`.
 * Every example is indexed in one store, with the blanks replaced by a
 * placeholder token so that no match runs across a blank. The example sharing
 * the longest run of words with the request wins, and the call cites it.
 * Arguments come from aligning the request with that example: the text under
 * each blank is that argument, typed and validated like any other.
 */
import type { LanguageModelV4FunctionTool } from "@ai-sdk/provider";
import { Store, tokenize } from "../../mod.ts";
import { normalizeWord } from "./matching.ts";

/** Stands in for a blank in the store; never typed in a request. */
export const BLANK = "⁂";

export type ExamplePart = { literal: string } | { blank: string };

export type RequestExample = {
  /** "example:<tool>#<index>". */
  id: string;
  tool: string;
  index: number;
  text: string;
  parts: ExamplePart[];
};

export type ExampleMatch = {
  example: RequestExample;
  /** The longest run of words shared with the request, in tokens. */
  length: number;
  /** Where that run is in the request: [start, end). */
  start: number;
  end: number;
  /** Example words matched in order, anywhere in the request. */
  aligned: number;
  /** Each blank's argument name -> [start, end) of the request under it. */
  regions: Map<string, [number, number]>;
};

/** A tool's example requests, from `providerOptions.syzygy.examples`. */
export function toolExamples(tool: LanguageModelV4FunctionTool): string[] {
  const examples = (
    tool.providerOptions?.syzygy as { examples?: unknown } | undefined
  )?.examples;
  return Array.isArray(examples)
    ? examples.filter((e): e is string => typeof e === "string")
    : [];
}

/** "convert {amount} {from}" -> literal words (normalized) and blanks. */
export function parseExample(text: string): ExamplePart[] {
  const parts: ExamplePart[] = [];
  let last = 0;
  const literals = (s: string) => {
    for (const t of tokenize(s))
      parts.push({ literal: normalizeWord(t.value) });
  };
  for (const m of text.matchAll(/\{([^{}]+)\}/g)) {
    literals(text.slice(last, m.index));
    parts.push({ blank: m[1].trim() });
    last = m.index! + m[0].length;
  }
  literals(text.slice(last));
  return parts;
}

export class ExampleIndex {
  readonly examples: RequestExample[];
  readonly store: Store;
  readonly #byId: Map<string, RequestExample>;

  constructor(tools: LanguageModelV4FunctionTool[]) {
    this.examples = tools.flatMap((tool) =>
      toolExamples(tool).map((text, index) => ({
        id: `example:${tool.name}#${index}`,
        tool: tool.name,
        index,
        text,
        parts: parseExample(text),
      })),
    );
    this.#byId = new Map(this.examples.map((e) => [e.id, e]));
    this.store = new Store(
      "examples",
      this.examples.map((e) => ({
        id: e.id,
        text: e.parts
          .map((p) => ("literal" in p ? p.literal : BLANK))
          .join(" "),
      })),
    );
  }

  /** Examples sharing at least `minLength` words in a row with the request, best first. */
  matches(request: string, minLength = 2): ExampleMatch[] {
    const tokens = tokenize(request);
    const words = tokens.map((t) => normalizeWord(t.value));
    const best = new Map<string, { length: number; i: number }>();
    for (let i = 0; i < words.length; i++) {
      let length = 0;
      while (
        i + length < words.length &&
        this.store.count(words.slice(i, i + length + 1)) > 0
      )
        length++;
      if (length < minLength) continue;
      for (const position of this.store.occurrences(
        words.slice(i, i + length),
      )) {
        const id = this.store.locate(position)?.document;
        if (!id) continue;
        const prior = best.get(id);
        if (!prior || length > prior.length) best.set(id, { length, i });
      }
    }
    return [...best]
      .map(([id, { length, i }]) => {
        const example = this.#byId.get(id)!;
        const { aligned, regions } = align(example.parts, tokens, words);
        return {
          example,
          length,
          start: tokens[i].start,
          end: tokens[i + length - 1].end,
          aligned,
          regions,
        };
      })
      .sort((a, b) => b.length - a.length || b.aligned - a.aligned);
  }
}

/**
 * Match the example's words to the request's in order (longest common
 * subsequence). Each blank then covers the request between the matched words
 * around it, or up to the request's edge when the example starts or ends
 * with a blank.
 */
function align(
  parts: ExamplePart[],
  tokens: { start: number; end: number }[],
  words: string[],
): { aligned: number; regions: Map<string, [number, number]> } {
  const n = parts.length;
  const m = words.length;
  // dp[a][b]: most example words matched in parts[a..] and words[b..].
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let a = n - 1; a >= 0; a--) {
    const part = parts[a];
    for (let b = m - 1; b >= 0; b--) {
      const skip = Math.max(dp[a + 1][b], dp[a][b + 1]);
      dp[a][b] =
        "literal" in part && part.literal === words[b]
          ? Math.max(skip, 1 + dp[a + 1][b + 1])
          : skip;
    }
  }
  // Recover which request word each example word matched.
  const matchedAt = new Array<number>(n).fill(-1);
  for (let a = 0, b = 0; a < n && b < m;) {
    const part = parts[a];
    if (
      "literal" in part &&
      part.literal === words[b] &&
      dp[a][b] === 1 + dp[a + 1][b + 1]
    ) {
      matchedAt[a++] = b++;
    } else if (dp[a + 1][b] >= dp[a][b + 1]) a++;
    else b++;
  }

  const regions = new Map<string, [number, number]>();
  parts.forEach((part, a) => {
    if (!("blank" in part)) return;
    let left = -1;
    for (let k = a - 1; k >= 0; k--)
      if (matchedAt[k] >= 0) {
        left = matchedAt[k];
        break;
      }
    let right = m;
    for (let k = a + 1; k < n; k++)
      if (matchedAt[k] >= 0) {
        right = matchedAt[k];
        break;
      }
    const first = left + 1;
    const last = right - 1;
    const at =
      first < tokens.length ? tokens[first].start : (tokens.at(-1)?.end ?? 0);
    // An empty region still binds the blank, so nothing is taken from elsewhere.
    regions.set(
      part.blank,
      first <= last ? [tokens[first].start, tokens[last].end] : [at, at],
    );
  });
  return { aligned: dp[0][0], regions };
}
