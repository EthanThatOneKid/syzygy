/**
 * Syzygy's lanes as Vercel AI SDK tools.
 *
 * An LLM decides when to call them; syzygy does the cited or verified work.
 * Refusals come back as tool results, never as thrown errors, so the model
 * can say "not in the corpus" instead of guessing. What the model sees is a
 * compact form (text plus citations, via `toModelOutput`); the application
 * still gets the full result, head scores included.
 */
import { jsonSchema, type Tool, tool } from "ai";
import {
  bunSubprocessRunner,
  type CodeRunner,
  type CodeTest,
  type EmittedSpan,
  type Engine,
  evaluateMath,
  extractCodeCandidates,
  parseSynthSpec,
  type SourceDocument,
  type StopReason,
  synthesizeOrRefuse,
  verifyCode,
} from "../../mod.ts";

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

export type SearchCorpusOutput =
  | Refusal
  | {
      refused: false;
      text: string;
      stopReason: StopReason;
      spans: EmittedSpan[];
    };

export type ExactMathOutput =
  { expression: string; exact: string; decimal: number } | { error: string };

export type SynthesizeFunctionOutput =
  | Refusal
  | {
      refused: true;
      reason: "ambiguous";
      /** Ask the user what this input should give. */
      probe: number[];
      alternatives: { program: string; output: number }[];
    }
  | { refused: false; program: string; code: string; examplesChecked: number }
  | { error: string };

export type VerifiedCodeOutput =
  | Refusal
  | {
      refused: false;
      code: string;
      language: string;
      source: { document: string; start: number; end: number };
      testsPassed: number;
      rejected: number;
    };

/** The tools that are always on. */
export type SyzygyTools = {
  searchCorpus: Tool<
    { prompt: string; maxTokens?: number },
    SearchCorpusOutput
  >;
  exactMath: Tool<{ expression: string }, ExactMathOutput>;
  synthesizeFunction: Tool<{ examples: string }, SynthesizeFunctionOutput>;
};
/** `verifiedCode`, added with `{ code: true }`. */
export type VerifiedCodeTool = Tool<
  { query: string; tests: CodeTest[] },
  VerifiedCodeOutput
>;

/**
 * Syzygy's lanes as an AI SDK `ToolSet`: `searchCorpus`, `exactMath` and
 * `synthesizeFunction`, plus `verifiedCode` when `options.code` is true.
 */
export function syzygyTools(
  engine: Engine,
  options: SyzygyToolsOptions & { code: true },
): SyzygyTools & { verifiedCode: VerifiedCodeTool };
export function syzygyTools(
  engine: Engine,
  options?: SyzygyToolsOptions,
): SyzygyTools;
export function syzygyTools(engine: Engine, options: SyzygyToolsOptions = {}) {
  const tools = baseTools(engine, options);
  return options.code
    ? { ...tools, verifiedCode: verifiedCodeTool(engine, options) }
    : tools;
}

function baseTools(engine: Engine, options: SyzygyToolsOptions): SyzygyTools {
  const maxTokensLimit = options.maxTokens ?? 80;

  const searchCorpus = tool({
    // Example requests for syzygy's own router (#12); other models ignore them.
    providerOptions: {
      syzygy: {
        examples: [
          "tell me about {prompt}",
          "what does the corpus say about {prompt}",
          "what do my notes say about {prompt}",
          "search my notes for {prompt}",
          "search for {prompt}",
          "look up {prompt}",
        ],
      },
    },
    description:
      "Continue a phrase using only text copied from the user's corpus, with the source of every span. " +
      "Pass wording likely to appear in the corpus itself, not a question. " +
      "Refuses when the corpus does not cover the phrase; never invent an answer after a refusal.",
    inputSchema: jsonSchema<{ prompt: string; maxTokens?: number }>({
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "A phrase to continue, e.g. 'the lighthouse keeper writes'.",
        },
        maxTokens: { type: "integer", minimum: 1, maximum: maxTokensLimit },
      },
      required: ["prompt"],
      additionalProperties: false,
    }),
    execute: ({ prompt, maxTokens }): SearchCorpusOutput => {
      const result = engine.generate(prompt, {
        maxTokens: Math.min(maxTokens ?? maxTokensLimit, maxTokensLimit),
      });
      if (result.refused)
        return { refused: true, reason: "insufficient-coverage" };
      return {
        refused: false,
        text: result.text,
        stopReason: result.stopReason,
        spans: result.spans,
      };
    },
    toModelOutput: ({ output }) => ({
      type: "json",
      value: output.refused
        ? { ...output }
        : {
            text: output.text,
            citations: output.spans.map((span) => citation(span)),
          },
    }),
  });

  const exactMath = tool({
    description:
      "Evaluate arithmetic exactly with rational numbers: + - * / ^, parentheses, integers and decimals. " +
      "Use this instead of doing arithmetic yourself. No variables or functions.",
    inputSchema: jsonSchema<{ expression: string }>({
      type: "object",
      properties: {
        expression: { type: "string", description: "e.g. '2/3 + 5/7'" },
      },
      required: ["expression"],
      additionalProperties: false,
    }),
    execute: ({ expression }): ExactMathOutput => {
      try {
        return evaluateMath(expression);
      } catch (error) {
        return { error: errorMessage(error) };
      }
    },
  });

  const synthesizeFunction = tool({
    description:
      "Find the simplest function from a list of numbers to a number that fits every example, " +
      "verified against all of them. Refuses when no program fits, or when programs that fit disagree " +
      "on a probe input; then ask what that input should give.",
    inputSchema: jsonSchema<{ examples: string }>({
      type: "object",
      properties: {
        examples: {
          type: "string",
          description: "Examples as '[1,2,3] -> 14; [4,5] -> 41'.",
        },
      },
      required: ["examples"],
      additionalProperties: false,
    }),
    execute: ({ examples }): SynthesizeFunctionOutput => {
      let parsed;
      try {
        parsed = parseSynthSpec(examples);
      } catch (error) {
        return { error: errorMessage(error) };
      }
      const result = synthesizeOrRefuse(parsed);
      if (!("refused" in result)) return { refused: false, ...result };
      if (result.refused === "no-fit")
        return { refused: true, reason: "no-fit" };
      return {
        refused: true,
        reason: "ambiguous",
        probe: result.probe,
        alternatives: result.alternatives,
      };
    },
  });

  return { searchCorpus, exactMath, synthesizeFunction };
}

function verifiedCodeTool(
  engine: Engine,
  options: SyzygyToolsOptions,
): VerifiedCodeTool {
  const runner = options.codeRunner ?? bunSubprocessRunner;
  const documents: SourceDocument[] = engine.stores.flatMap(
    (store) => store.documents,
  );
  const verifiedCode = tool({
    description:
      "Find a function in the corpus's code that passes every given test, by running the candidates. " +
      "Returns the passing code and where it came from, or refuses when none passes.",
    inputSchema: jsonSchema<{ query: string; tests: CodeTest[] }>({
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "What the code does, e.g. 'palindrome'.",
        },
        tests: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              call: {
                type: "string",
                description:
                  "A JavaScript call, e.g. \"isPalindrome('racecar')\".",
              },
              expected: { description: "The JSON value the call must return." },
            },
            required: ["call", "expected"],
            additionalProperties: false,
          },
        },
      },
      required: ["query", "tests"],
      additionalProperties: false,
    }),
    execute: async ({ query, tests }): Promise<VerifiedCodeOutput> => {
      const candidates = extractCodeCandidates(documents, query);
      const verified = await verifyCode(candidates, tests, runner);
      if (!verified) {
        return {
          refused: true,
          reason: candidates.length ? "no-pass" : "no-candidates",
        };
      }
      const { candidate, testsPassed, rejected } = verified;
      return {
        refused: false,
        code: candidate.code,
        language: candidate.language,
        source: candidate.source,
        testsPassed,
        rejected,
      };
    },
    toModelOutput: ({ output }) => ({
      type: "json",
      value: output.refused
        ? { ...output }
        : {
            code: output.code,
            testsPassed: output.testsPassed,
            citation: { ...output.source, quote: output.code },
          },
    }),
  });

  return verifiedCode;
}

function citation(span: EmittedSpan): Citation {
  const { store, document, start, end } = span.source;
  return { store, document, start, end, quote: span.quote };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
