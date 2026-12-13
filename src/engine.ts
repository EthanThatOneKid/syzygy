import {
  type CandidateSpan,
  type SourceDocument,
  type SpanSearch,
  type SpanSource,
  Store,
} from "./store.ts";
import { detokenize, keywords, tokenValues } from "./tokenizer.ts";

/**
 * The four steering heads. Every candidate span is scored by all four, and
 * the breakdown is returned with the result — the scoring is inspectable,
 * not a hidden logit.
 */
export interface HeadScores {
  /**
   * 1 for a span from the step's longest context match, minus 0.2 for each
   * backoff level below it. Longer matched context is a stronger
   * continuation signal.
   */
  continuity: number;
  /** How often this span followed a matching context in the corpus. */
  frequency: number;
  /** Overlap between the span and the prompt's content words. */
  relevance: number;
  /** 1 when the span comes from caller-supplied context or web pages. */
  copy: number;
  /** Penalty for repeating spans or token trigrams already emitted. */
  antiLoop: number;
}

export interface HeadWeights {
  continuity: number;
  frequency: number;
  relevance: number;
  copy: number;
  antiLoop: number;
}

export const DEFAULT_WEIGHTS: HeadWeights = {
  continuity: 4,
  frequency: 0.7,
  relevance: 1.2,
  copy: 1.0,
  antiLoop: 2.5,
};

export interface EmittedSpan {
  text: string;
  quote: string;
  source: SpanSource;
  matchLength: number;
  occurrences: number;
  score: number;
  heads: HeadScores;
}

export type StopReason =
  "max-tokens" | "insufficient-coverage" | "sentence-complete";

export interface GenerateOptions {
  /** Maximum tokens to emit. Default 80. */
  maxTokens?: number;
  /** Maximum tokens copied per span. Default 12. */
  spanTokens?: number;
  /** Shortest context match worth continuing from. Default 2. */
  minMatch?: number;
  /** Longest context considered. Default 24. */
  maxMatch?: number;
  /**
   * 0 (default) is greedy: always take the best-scoring span. Above 0,
   * sample from a softmax over scores at this temperature.
   */
  temperature?: number;
  /** Seed for sampling, so a run is reproducible. Default 1. */
  seed?: number;
  weights?: Partial<HeadWeights>;
  /**
   * Caller-supplied documents indexed on the fly as the "context" store.
   * Spans copied from here get the copy head's boost and cite the context
   * document as their source.
   */
  contextDocuments?: SourceDocument[];
  /**
   * Fetched web pages (from `fetchPages`) indexed on the fly as the "web"
   * store. Like context, they get the copy head's boost; spans cite the
   * page's URL and offsets into its extracted text.
   */
  webDocuments?: SourceDocument[];
}

export interface GenerateResult {
  text: string;
  spans: EmittedSpan[];
  stopReason: StopReason;
  /** True when nothing could be emitted: the corpus does not cover this. */
  refused: boolean;
}

/**
 * A zero-weights language engine: generation is span decoding over suffix
 * arrays, steered by explicit scoring heads. There is no neural network and
 * no training; the corpus itself is the model, and every emitted span cites
 * the document and character offsets it was copied from.
 */
export class Engine {
  readonly stores: SpanSearch[];

  /** Stores to search: `Store`s, `ShardedStore`s, or both. */
  constructor(stores: SpanSearch[]) {
    if (stores.length === 0) {
      throw new Error("Engine needs at least one store");
    }
    this.stores = stores;
  }

  static fromDocuments(
    documents: SourceDocument[],
    storeName = "corpus",
  ): Engine {
    return new Engine([new Store(storeName, documents)]);
  }

  get tokenCount(): number {
    return this.stores.reduce((sum, store) => sum + store.tokenCount, 0);
  }

  generate(prompt: string, options: GenerateOptions = {}): GenerateResult {
    const maxTokens = options.maxTokens ?? 80;
    const spanTokens = options.spanTokens ?? 12;
    const minMatch = options.minMatch ?? 2;
    const maxMatch = options.maxMatch ?? 24;
    const temperature = options.temperature ?? 0;
    const weights = { ...DEFAULT_WEIGHTS, ...options.weights };
    const random = mulberry32(options.seed ?? 1);

    const stores: SpanSearch[] = [];
    if (options.contextDocuments?.length) {
      stores.push(new Store("context", options.contextDocuments));
    }
    if (options.webDocuments?.length) {
      stores.push(new Store("web", options.webDocuments));
    }
    stores.push(...this.stores);

    const promptKeywords = keywords(prompt);
    const context = tokenValues(prompt);
    const emittedTexts: string[] = [];
    const emittedValues: string[] = [];
    const emittedSpanKeys = new Set<string>();
    const spans: EmittedSpan[] = [];
    let stopReason: StopReason = "max-tokens";
    let text = "";

    while (emittedValues.length < maxTokens) {
      const candidates = this.#candidates(
        stores,
        context,
        minMatch,
        maxMatch,
        Math.min(spanTokens, maxTokens - emittedValues.length),
      );
      if (candidates.length === 0) {
        stopReason = "insufficient-coverage";
        break;
      }

      const maxOccurrences = Math.max(...candidates.map((c) => c.occurrences));
      const longest = Math.max(...candidates.map((c) => c.matchLength));
      const scored = candidates.map((candidate) => {
        const heads = scoreHeads(
          candidate,
          promptKeywords,
          emittedValues,
          emittedSpanKeys,
          longest,
          maxOccurrences,
        );
        const score =
          weights.continuity * heads.continuity +
          weights.frequency * heads.frequency +
          weights.relevance * heads.relevance +
          weights.copy * heads.copy -
          weights.antiLoop * heads.antiLoop;
        return { candidate, heads, score };
      });
      scored.sort((a, b) => b.score - a.score);

      const chosen =
        temperature > 0 ? sample(scored, temperature, random) : scored[0];
      const { candidate, heads, score } = chosen;

      // Output is the source's own text, whitespace collapsed: exact
      // characters ("29/21", "8.04672"), and a citation's output slice is
      // its quote up to whitespace.
      const spanText = collapseWhitespace(candidate.quote);
      if (text !== "")
        text += separator(
          spans[spans.length - 1],
          candidate,
          stores,
          emittedTexts,
        );
      text += spanText;
      spans.push({
        text: spanText,
        quote: candidate.quote,
        source: candidate.source,
        matchLength: candidate.matchLength,
        occurrences: candidate.occurrences,
        score,
        heads,
      });
      emittedSpanKeys.add(candidate.values.join(""));
      emittedTexts.push(...candidate.texts);
      emittedValues.push(...candidate.values);
      context.push(...candidate.values);

      const last = candidate.values[candidate.values.length - 1];
      if (
        (last === "." || last === "!" || last === "?") &&
        emittedValues.length >= maxTokens
      ) {
        stopReason = "sentence-complete";
      }
    }

    return {
      text,
      spans,
      stopReason,
      refused: spans.length === 0,
    };
  }

  /**
   * Candidates from every store at every backoff level from the longest
   * match down to `minMatch`. Merging levels is what gives the heads a real
   * choice: the longest match is the most faithful continuation, shorter
   * matches offer the stitches that let generation change direction.
   */
  #candidates(
    stores: SpanSearch[],
    context: string[],
    minMatch: number,
    maxMatch: number,
    spanTokens: number,
  ): CandidateSpan[] {
    const all: CandidateSpan[] = [];
    const seen = new Set<string>();
    for (const store of stores) {
      const longest = store.longestSuffixMatch(context, maxMatch);
      for (let length = longest; length >= minMatch; length--) {
        for (const candidate of store.candidates(context, length, spanTokens)) {
          const key = candidate.source.store + "" + candidate.values.join("");
          if (seen.has(key)) continue;
          seen.add(key);
          all.push(candidate);
        }
        // The top few backoff levels carry almost all of the signal;
        // walking every level to minMatch floods the heads with noise.
        if (longest - length >= BACKOFF_LEVELS) break;
      }
    }
    return all;
  }
}

/** Backoff levels pooled below the longest match at each step. */
const BACKOFF_LEVELS = 4;

function scoreHeads(
  candidate: CandidateSpan,
  promptKeywords: Set<string>,
  emittedValues: string[],
  emittedSpanKeys: Set<string>,
  longest: number,
  maxOccurrences: number,
): HeadScores {
  // Relative to this step's longest match across all stores, not to
  // maxMatch: early in generation the context is short, and a fixed scale
  // made the gap between the longest match and a backoff level too small
  // to matter (#42).
  const continuity =
    1 - (longest - candidate.matchLength) / (BACKOFF_LEVELS + 1);
  const frequency =
    Math.log1p(candidate.occurrences) / Math.log1p(Math.max(maxOccurrences, 1));

  let overlap = 0;
  for (const value of new Set(candidate.values)) {
    if (promptKeywords.has(value)) overlap++;
  }
  const relevance =
    promptKeywords.size === 0
      ? 0
      : overlap / Math.sqrt(candidate.values.length);

  const copy =
    candidate.source.store === "context" || candidate.source.store === "web"
      ? 1
      : 0;

  let antiLoop = 0;
  if (emittedSpanKeys.has(candidate.values.join(""))) {
    antiLoop = 1;
  } else if (emittedValues.length >= 3 && candidate.values.length >= 3) {
    const emittedTrigrams = new Set<string>();
    for (let i = 0; i + 3 <= emittedValues.length; i++) {
      emittedTrigrams.add(emittedValues.slice(i, i + 3).join(""));
    }
    let repeated = 0;
    let total = 0;
    for (let i = 0; i + 3 <= candidate.values.length; i++) {
      total++;
      if (emittedTrigrams.has(candidate.values.slice(i, i + 3).join("")))
        repeated++;
    }
    antiLoop = total === 0 ? 0 : repeated / total;
  }

  return { continuity, frequency, relevance, copy, antiLoop };
}

function sample<T extends { score: number }>(
  scored: T[],
  temperature: number,
  random: () => number,
): T {
  const top = scored.slice(0, 24);
  const max = top[0].score;
  const weights = top.map((entry) =>
    Math.exp((entry.score - max) / temperature),
  );
  const total = weights.reduce((sum, w) => sum + w, 0);
  let roll = random() * total;
  for (let i = 0; i < top.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return top[i];
  }
  return top[top.length - 1];
}

/** Small deterministic PRNG so sampled runs are reproducible. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A source quote as emitted: each run of whitespace becomes one space. */
export function collapseWhitespace(quote: string): string {
  return quote.replace(/\s+/g, " ").trim();
}

/**
 * What goes between two emitted spans. When the second span continues the
 * first in the same document, it is the source's own separator, collapsed:
 * "8." followed by "04672" stays "8.04672". Otherwise the usual spacing rule
 * applies at the boundary tokens.
 */
function separator(
  previous: EmittedSpan,
  next: CandidateSpan,
  stores: SpanSearch[],
  emittedTexts: string[],
): string {
  const a = previous.source;
  const b = next.source;
  if (a.store === b.store && a.document === b.document && a.end <= b.start) {
    const doc = stores.find((s) => s.name === a.store)?.document(a.document);
    const gap = doc?.text.slice(a.end, b.start);
    if (gap !== undefined && /^\s*$/.test(gap)) return gap === "" ? "" : " ";
  }
  const boundary = [emittedTexts[emittedTexts.length - 1], next.texts[0]];
  return detokenize(boundary) === boundary.join("") ? "" : " ";
}
