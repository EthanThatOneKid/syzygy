/**
 * Syzygy's lanes as Vercel AI SDK tools.
 *
 * An LLM decides when to call them; syzygy does the cited or verified work.
 * Refusals come back as tool results, never as thrown errors, so the model
 * can say "not in the corpus" instead of guessing. What the model sees is a
 * compact form (text plus citations, via `toModelOutput`); the application
 * still gets the full result, head scores included.
 */
import { type Tool } from "ai";
import { type CodeRunner, type CodeTest, type EmittedSpan, type Engine, type StopReason } from "../../mod.ts";
export interface SyzygyToolsOptions {
    /**
     * Add `verifiedCode`. It runs code from the corpus in a subprocess with a
     * stripped environment and a timeout, which is process isolation, not a
     * security sandbox: only enable it for corpora you trust.
     */
    code?: boolean;
    /** Runs code candidates; inject one backed by an OS sandbox. */
    codeRunner?: CodeRunner;
    /** Default and maximum `maxTokens` for `searchCorpus`. Default 80. */
    maxTokens?: number;
}
/** Where a piece of text came from: `text.slice(start, end) === quote`. */
export type Citation = {
    /** The store the document is in, so ids from different stores stay apart. */
    store: string;
    document: string;
    start: number;
    end: number;
    quote: string;
};
export type Refusal = {
    refused: true;
    reason: string;
};
export type SearchCorpusOutput = Refusal | {
    refused: false;
    text: string;
    stopReason: StopReason;
    spans: EmittedSpan[];
};
export type ExactMathOutput = {
    expression: string;
    exact: string;
    decimal: number;
} | {
    error: string;
};
export type SynthesizeFunctionOutput = Refusal | {
    refused: true;
    reason: "ambiguous";
    /** Ask the user what this input should give. */
    probe: number[];
    alternatives: {
        program: string;
        output: number;
    }[];
} | {
    refused: false;
    program: string;
    code: string;
    examplesChecked: number;
} | {
    error: string;
};
export type VerifiedCodeOutput = Refusal | {
    refused: false;
    code: string;
    language: string;
    source: {
        document: string;
        start: number;
        end: number;
    };
    testsPassed: number;
    rejected: number;
};
/** The tools that are always on. */
export type SyzygyTools = {
    searchCorpus: Tool<{
        prompt: string;
        maxTokens?: number;
    }, SearchCorpusOutput>;
    exactMath: Tool<{
        expression: string;
    }, ExactMathOutput>;
    synthesizeFunction: Tool<{
        examples: string;
    }, SynthesizeFunctionOutput>;
};
/** `verifiedCode`, added with `{ code: true }`. */
export type VerifiedCodeTool = Tool<{
    query: string;
    tests: CodeTest[];
}, VerifiedCodeOutput>;
/**
 * Syzygy's lanes as an AI SDK `ToolSet`: `searchCorpus`, `exactMath` and
 * `synthesizeFunction`, plus `verifiedCode` when `options.code` is true.
 */
export declare function syzygyTools(engine: Engine, options: SyzygyToolsOptions & {
    code: true;
}): SyzygyTools & {
    verifiedCode: VerifiedCodeTool;
};
export declare function syzygyTools(engine: Engine, options?: SyzygyToolsOptions): SyzygyTools;
