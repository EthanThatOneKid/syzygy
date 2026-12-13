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
export { Engine } from "./src/engine.js";
export { Store } from "./src/store.js";
export { buildShards, indexFilesIn, MAX_SHARD_TOKENS, ShardedStore, } from "./src/sharded.js";
export { INDEX_FORMAT_VERSION } from "./src/index_file.js";
export { buildSuffixArray } from "./src/suffix_array.js";
export { detokenize, keywords, tokenize, TOKENIZER_VERSION, tokenValues, } from "./src/tokenizer.js";
export { evaluateMath, Fraction } from "./src/math.js";
export { parseSynthSpec, synthesize, synthesizeOrRefuse } from "./src/synth.js";
export { bunSubprocessRunner, extractCodeCandidates, verifyCode, } from "./src/code.js";
export { bubblewrapRunner, sandboxExecRunner, selectCodeRunner, } from "./src/sandbox.js";
export { extractHtmlText, fetchPages, isPrivateAddress } from "./src/web.js";
export { createHandler } from "./src/server.js";
