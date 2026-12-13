import { type SourceDocument, type SpanSearch, type SpanSource } from "./store.ts";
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
export declare const DEFAULT_WEIGHTS: HeadWeights;
export interface EmittedSpan {
    text: string;
    quote: string;
    source: SpanSource;
    matchLength: number;
    occurrences: number;
    score: number;
    heads: HeadScores;
}
export type StopReason = "max-tokens" | "insufficient-coverage" | "sentence-complete";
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
export declare class Engine {
    #private;
    readonly stores: SpanSearch[];
    /** Stores to search: `Store`s, `ShardedStore`s, or both. */
    constructor(stores: SpanSearch[]);
    static fromDocuments(documents: SourceDocument[], storeName?: string): Engine;
    get tokenCount(): number;
    generate(prompt: string, options?: GenerateOptions): GenerateResult;
}
/** Small deterministic PRNG so sampled runs are reproducible. */
export declare function mulberry32(seed: number): () => number;
/** A source quote as emitted: each run of whitespace becomes one space. */
export declare function collapseWhitespace(quote: string): string;
