/**
 * Syzygy — a zero-weights language engine.
 *
 * Generation is infinity-gram span decoding over suffix arrays, steered by
 * explicit scoring heads (continuity, frequency, relevance, copy,
 * anti-loop). No neural network, no training: the corpus is the model, and
 * every emitted span cites the document and character offsets it was
 * copied from.
 *
 * @example
 * ```ts
 * import { Engine } from "./mod.ts";
 *
 * const engine = Engine.fromDocuments([
 *   { id: "tides.md", text: "The tide comes in over the wet sand..." },
 * ]);
 * const result = engine.generate("The tide comes in");
 * console.log(result.text, result.spans[0].source);
 * ```
 */
export { Engine } from "./src/engine.ts";
export type {
  EmittedSpan,
  GenerateOptions,
  GenerateResult,
  HeadScores,
  HeadWeights,
  StopReason,
} from "./src/engine.ts";
export { Store } from "./src/store.ts";
export type {
  Backend,
  CandidateSpan,
  LoadOptions,
  SourceDocument,
  SpanSearch,
  SpanSource,
  StoreOptions,
} from "./src/store.ts";
export {
  buildShards,
  indexFilesIn,
  MAX_SHARD_TOKENS,
  ShardedStore,
} from "./src/sharded.ts";
export { INDEX_FORMAT_VERSION } from "./src/index_file.ts";
export type {
  FMStoreIndex,
  ShardInfo,
  StoreIndex,
  SuffixArrayIndex,
} from "./src/index_file.ts";
export { buildSuffixArray } from "./src/suffix_array.ts";
export {
  detokenize,
  keywords,
  tokenize,
  TOKENIZER_VERSION,
  tokenValues,
} from "./src/tokenizer.ts";
export type { Token } from "./src/tokenizer.ts";
export { evaluateMath, Fraction } from "./src/math.ts";
export type { MathResult } from "./src/math.ts";
export { parseSynthSpec, synthesize, synthesizeOrRefuse } from "./src/synth.ts";
export type { SynthExample, SynthRefusal, SynthResult } from "./src/synth.ts";
export {
  bunSubprocessRunner,
  extractCodeCandidates,
  verifyCode,
} from "./src/code.ts";
export type {
  CodeCandidate,
  CodeRunner,
  CodeRunResult,
  CodeTest,
  VerifiedCode,
} from "./src/code.ts";
export {
  bubblewrapRunner,
  sandboxExecRunner,
  selectCodeRunner,
} from "./src/sandbox.ts";
export type {
  CodeRunnerKind,
  SelectCodeRunnerOptions,
  SelectedCodeRunner,
} from "./src/sandbox.ts";
export { extractHtmlText, fetchPages, isPrivateAddress } from "./src/web.ts";
export type {
  AddressCheck,
  FetchPagesOptions,
  FetchPagesResult,
  WebErrorCode,
  WebPage,
  WebPageError,
} from "./src/web.ts";
export { createHandler } from "./src/server.ts";
export type { HandlerOptions } from "./src/server.ts";
