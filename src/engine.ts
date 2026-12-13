import {
  type CandidateSpan,
  type SourceDocument,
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
  /** Longer matched context is a stronger continuation signal. */
  continuity: number;
  /** How often this span followed a matching context in the corpus. */
  frequency: number;
  /** Overlap between the span and the prompt's content words. */
  relevance: number;
  /** 1 when the span comes from caller-supplied context, else 0. */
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
  continuity: 2.2,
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
  /**
   * How many span sequences to keep at each step. 1 (default) is greedy
   * decoding, or sampling when temperature is above 0. Above 1, each beam
   * is extended by its best spans, beams are ranked by token-weighted mean
   * span score, and the best beam is returned. Beam search is
   * deterministic, so temperature and seed are ignored when it is on.
   */
  beamWidth?: number;
  weights?: Partial<HeadWeights>;
  /**
   * Caller-supplied documents indexed on the fly as the "context" store.
   * Spans copied from here get the copy head's boost and cite the context
   * document as their source.
   */
  contextDocuments?: SourceDocument[];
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
  readonly stores: Store[];

  constructor(stores: Store[]) {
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
    const beamWidth = Math.max(1, Math.floor(options.beamWidth ?? 1));
    const weights = { ...DEFAULT_WEIGHTS, ...options.weights };
    const random = mulberry32(options.seed ?? 1);

    const stores = options.contextDocuments?.length
      ? [new Store("context", options.contextDocuments), ...this.stores]
      : this.stores;

    const promptKeywords = keywords(prompt);
    // Candidates depend only on the last maxMatch context tokens and the
    // token budget, so beams that reach the same tail share one lookup.
    const lookups = new Map<string, CandidateSpan[]>();
    const candidatesFor = (beam: Beam): CandidateSpan[] => {
      const budget = Math.min(spanTokens, maxTokens - beam.values.length);
      const tail = beam.context.slice(-maxMatch);
      const key = budget + "\u0001" + tail.join("\u0000");
      let found = lookups.get(key);
      if (!found) {
        found = this.#candidates(stores, tail, minMatch, maxMatch, budget);
        lookups.set(key, found);
      }
      return found;
    };

    let beams: Beam[] = [
      {
        context: tokenValues(prompt),
        texts: [],
        values: [],
        spanKeys: new Set(),
        spans: [],
        text: "",
        stopReason: null,
        weighted: 0,
      },
    ];

    while (beams.some((beam) => beam.stopReason === null)) {
      const next: Beam[] = [];
      for (const beam of beams) {
        if (beam.stopReason !== null) {
          next.push(beam);
          continue;
        }
        const candidates = candidatesFor(beam);
        if (candidates.length === 0) {
          next.push({ ...beam, stopReason: "insufficient-coverage" });
          continue;
        }

        // Every beam scores against its own history, so anti-loop sees
        // only what that beam has emitted.
        const maxOccurrences = Math.max(
          ...candidates.map((c) => c.occurrences),
        );
        const scored = candidates.map((candidate) => {
          const heads = scoreHeads(
            candidate,
            promptKeywords,
            beam.values,
            beam.spanKeys,
            maxMatch,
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
          beamWidth === 1
            ? [
                temperature > 0
                  ? sample(scored, temperature, random)
                  : scored[0],
              ]
            : scored.slice(0, beamWidth);
        for (const { candidate, heads, score } of chosen) {
          next.push(extend(beam, candidate, heads, score, stores, maxTokens));
        }
      }
      // Stable sort: ties keep expansion order, so decoding is deterministic.
      next.sort((a, b) => beamScore(b) - beamScore(a));
      beams = next.slice(0, beamWidth);
    }

    const best = beams[0];
    return {
      text: best.text,
      spans: best.spans,
      stopReason: best.stopReason ?? "max-tokens",
      refused: best.spans.length === 0,
    };
  }

  /**
   * Candidates from every store at every backoff level from the longest
   * match down to `minMatch`. Merging levels is what gives the heads a real
   * choice: the longest match is the most faithful continuation, shorter
   * matches offer the stitches that let generation change direction.
   */
  #candidates(
    stores: Store[],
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
        if (longest - length >= 4) break;
      }
    }
    return all;
  }
}

/** One partial span sequence and the decoding state it carries. */
interface Beam {
  /** Prompt tokens followed by every emitted token value. */
  context: string[];
  texts: string[];
  values: string[];
  spanKeys: Set<string>;
  spans: EmittedSpan[];
  text: string;
  /** Null while the beam can still be extended. */
  stopReason: StopReason | null;
  /** Sum of each span's score times its token count. */
  weighted: number;
}

/**
 * A beam's score: the mean span score per emitted token. Each token is
 * credited with the score of the span that emitted it, so a beam is never
 * rewarded just for cutting its text into more spans, and beams of
 * different lengths compare fairly.
 */
function beamScore(beam: Beam): number {
  return beam.values.length === 0 ? 0 : beam.weighted / beam.values.length;
}

/** A new beam: `beam` with one more span. The old beam is not changed. */
function extend(
  beam: Beam,
  candidate: CandidateSpan,
  heads: HeadScores,
  score: number,
  stores: Store[],
  maxTokens: number,
): Beam {
  // Output is the source's own text, whitespace collapsed: exact
  // characters ("29/21", "8.04672"), and a citation's output slice is
  // its quote up to whitespace.
  const spanText = collapseWhitespace(candidate.quote);
  const gap =
    beam.text === ""
      ? ""
      : separator(
          beam.spans[beam.spans.length - 1],
          candidate,
          stores,
          beam.texts,
        );
  const values = [...beam.values, ...candidate.values];
  const last = candidate.values[candidate.values.length - 1];
  let stopReason: StopReason | null = null;
  if (values.length >= maxTokens) {
    stopReason =
      last === "." || last === "!" || last === "?"
        ? "sentence-complete"
        : "max-tokens";
  }
  const spanKeys = new Set(beam.spanKeys);
  spanKeys.add(candidate.values.join("\u0001"));
  return {
    context: [...beam.context, ...candidate.values],
    texts: [...beam.texts, ...candidate.texts],
    values,
    spanKeys,
    spans: [
      ...beam.spans,
      {
        text: spanText,
        quote: candidate.quote,
        source: candidate.source,
        matchLength: candidate.matchLength,
        occurrences: candidate.occurrences,
        score,
        heads,
      },
    ],
    text: beam.text + gap + spanText,
    stopReason,
    weighted: beam.weighted + score * candidate.values.length,
  };
}

function scoreHeads(
  candidate: CandidateSpan,
  promptKeywords: Set<string>,
  emittedValues: string[],
  emittedSpanKeys: Set<string>,
  maxMatch: number,
  maxOccurrences: number,
): HeadScores {
  const continuity = Math.min(candidate.matchLength / maxMatch, 1);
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

  const copy = candidate.source.store === "context" ? 1 : 0;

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
  stores: Store[],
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
