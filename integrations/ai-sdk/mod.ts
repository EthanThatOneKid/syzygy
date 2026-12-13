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
export {
  BUILT_IN_PARSERS,
  DEFAULT_ROUTE_STAGES,
  exampleStage,
  fillFromSchema,
  parserStage,
  routeToolCall,
  schemaStage,
} from "./router.ts";
export type {
  ArgumentSpan,
  ParsedCall,
  RoutedCall,
  RouteStage,
  ToolParser,
} from "./router.ts";
export { BUILT_IN_RESULT_PATHS, chainCall, planCalls } from "./plan.ts";
export type { EarlierResult, PlanPart } from "./plan.ts";
export { normalizeWord, pickEnums } from "./matching.ts";
export type { EnumPick } from "./matching.ts";
export {
  lex,
  pattern,
  phrase,
  read,
  readerParser,
  render,
  rewrite,
  word,
} from "./rewrite.ts";
export type {
  Piece,
  Reader,
  Reading,
  Rewrite,
  Rule,
  RuleSet,
} from "./rewrite.ts";
export {
  ARITHMETIC_FORMS,
  ARITHMETIC_RULE_SETS,
  FRACTION_WORDS,
  FUNCTION_EXAMPLE_NOTATION,
  FUNCTION_EXAMPLE_SEPARATORS,
  MATH_READER,
  NUMBER_WORDS,
  OPERATOR_WORDS,
  partialParseGuard,
  SYNTH_READER,
} from "./rules.ts";
export {
  answer,
  BUILT_IN_TEMPLATES,
  canonicalJson,
  DEFAULT_ANSWER_STRATEGIES,
  failureAnswer,
  firstScalarAnswer,
  keyValueAnswer,
  relevantFieldsAnswer,
  templateAnswer,
  textFieldAnswer,
  valueText,
} from "./answers.ts";
export type {
  AnswerContext,
  AnswerPart,
  AnswerStrategy,
  CanonicalJson,
} from "./answers.ts";
export { BLANK, ExampleIndex, parseExample, toolExamples } from "./examples.ts";
export type { ExampleMatch, ExamplePart, RequestExample } from "./examples.ts";
