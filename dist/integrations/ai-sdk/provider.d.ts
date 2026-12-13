/**
 * Syzygy as a Vercel AI SDK model (LanguageModelV4).
 *
 * - A call turn (the last message is from the user) routes to the tools
 *   passed in and emits a tool call when one fits. A request with several
 *   asks gets one call per ask in the same step (plan.ts). Otherwise it
 *   continues the request from the corpus.
 * - A chained turn (tool results follow, and a part of the request waits for
 *   one of them) routes that part with a value copied from the result.
 * - An answer turn (tool results follow the last user message) answers by
 *   copying from the tool results through answer strategies and templates
 *   (answers.ts), cited as `tool:<name>`, `input:<name>` and `template:<name>`.
 * - Text is always copied from a source and carries native citations; the
 *   full spans are in `providerMetadata.syzygy`.
 */
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4StreamResult } from "@ai-sdk/provider";
import { type Engine } from "../../mod.ts";
import { type AnswerStrategy } from "./answers.ts";
import { type RouteStage, type ToolParser } from "./router.ts";
export type SyzygyProviderSettings = {
    engine: Engine;
    /** Parsers for your own tools, by tool name; see router.ts. */
    toolParsers?: Record<string, ToolParser>;
    /** Tokens to emit when the call sets no maxOutputTokens. Default 80. */
    maxTokens?: number;
    /**
     * Answer templates by tool name, e.g. `{ getWeather: "{city}: {temperature}°" }`.
     * A tool's own `providerOptions.syzygy.answer` wins over these, and these
     * win over the built-in templates for syzygy's tools.
     */
    answerTemplates?: Record<string, string>;
    /** How to answer from a result; default DEFAULT_ANSWER_STRATEGIES. */
    answerStrategies?: AnswerStrategy[];
    /** How to choose a tool; default DEFAULT_ROUTE_STAGES (parsers, examples, schema). */
    routeStages?: RouteStage[];
};
export type SyzygyProvider = {
    (modelId?: string): SyzygyLanguageModel;
    languageModel(modelId?: string): SyzygyLanguageModel;
};
export declare function createSyzygy(settings: SyzygyProviderSettings): SyzygyProvider;
export declare class SyzygyLanguageModel implements LanguageModelV4 {
    #private;
    readonly specificationVersion = "v4";
    readonly provider = "syzygy";
    readonly supportedUrls: {};
    readonly modelId: string;
    constructor(modelId: string, settings: SyzygyProviderSettings);
    doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult>;
    doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult>;
}
