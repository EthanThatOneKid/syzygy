/**
 * syzygy-ai-sdk: Syzygy for the Vercel AI SDK.
 *
 * @example
 * ```ts
 * import { generateText } from "ai";
 * import { Engine } from "../../mod.ts";
 * import { syzygyTools } from "./mod.ts";
 *
 * const { text } = await generateText({
 *   model,
 *   tools: syzygyTools(Engine.fromDocuments(docs)),
 *   prompt: "What does the lighthouse keeper write? Cite the source.",
 * });
 * ```
 */
export { syzygyTools } from "./tools.ts";
export type {
  Citation,
  ExactMathOutput,
  Refusal,
  SearchCorpusOutput,
  SynthesizeFunctionOutput,
  SyzygyTools,
  SyzygyToolsOptions,
  VerifiedCodeOutput,
  VerifiedCodeTool,
} from "./tools.ts";
export { createSyzygy, SyzygyLanguageModel } from "./provider.ts";
export type { SyzygyProvider, SyzygyProviderSettings } from "./provider.ts";
export { BUILT_IN_PARSERS, routeToolCall } from "./router.ts";
export type {
  ArgumentSpan,
  ParsedCall,
  RoutedCall,
  ToolParser,
} from "./router.ts";
export { normalizeWord, pickEnums } from "./matching.ts";
export type { EnumPick } from "./matching.ts";
