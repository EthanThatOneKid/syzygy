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
export { syzygyTools } from "./tools.js";
export { createSyzygy, SyzygyLanguageModel } from "./provider.js";
export { BUILT_IN_PARSERS, DEFAULT_ROUTE_STAGES, exampleStage, fillFromSchema, parserStage, routeToolCall, schemaStage, } from "./router.js";
export { BUILT_IN_RESULT_PATHS, chainCall, planCalls } from "./plan.js";
export { normalizeWord, pickEnums } from "./matching.js";
export { lex, pattern, phrase, read, readerParser, render, rewrite, word, } from "./rewrite.js";
export { ARITHMETIC_FORMS, ARITHMETIC_RULE_SETS, FRACTION_WORDS, FUNCTION_EXAMPLE_NOTATION, FUNCTION_EXAMPLE_SEPARATORS, MATH_READER, NUMBER_WORDS, OPERATOR_WORDS, partialParseGuard, SYNTH_READER, } from "./rules.js";
export { answer, BUILT_IN_TEMPLATES, canonicalJson, DEFAULT_ANSWER_STRATEGIES, failureAnswer, firstScalarAnswer, keyValueAnswer, relevantFieldsAnswer, templateAnswer, textFieldAnswer, valueText, } from "./answers.js";
export { BLANK, ExampleIndex, parseExample, toolExamples } from "./examples.js";
