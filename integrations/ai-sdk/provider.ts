/**
 * Syzygy as a Vercel AI SDK model (LanguageModelV4).
 *
 * - A call turn (the last message is from the user) routes to one of the
 *   tools passed in, when one fits, and emits a tool call. Otherwise it
 *   continues the request from the corpus.
 * - An answer turn (tool results follow the last user message) answers by
 *   copying from the tool results through answer strategies and templates
 *   (answers.ts), cited as `tool:<name>`, `input:<name>` and `template:<name>`.
 * - Text is always copied from a source and carries native citations; the
 *   full spans are in `providerMetadata.syzygy`.
 */
import type {
  JSONObject,
  JSONValue,
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Citation,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4FunctionTool,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4ToolResultOutput,
  LanguageModelV4Usage,
  SharedV4ProviderMetadata,
  SharedV4Warning,
} from "@ai-sdk/provider";
import { type Engine, type SourceDocument, tokenize } from "../../mod.ts";
import {
  answer,
  type AnswerContext,
  type AnswerPart,
  type AnswerStrategy,
  BUILT_IN_TEMPLATES,
  canonicalJson,
  DEFAULT_ANSWER_STRATEGIES,
} from "./answers.ts";
import { type RouteStage, routeToolCall, type ToolParser } from "./router.ts";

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

export function createSyzygy(settings: SyzygyProviderSettings): SyzygyProvider {
  const model = (modelId = "default") =>
    new SyzygyLanguageModel(modelId, settings);
  return Object.assign(model, { languageModel: model });
}

type Turn = {
  content: LanguageModelV4Content[];
  finishReason: LanguageModelV4FinishReason;
  usage: LanguageModelV4Usage;
  providerMetadata: SharedV4ProviderMetadata;
  warnings: SharedV4Warning[];
};

export class SyzygyLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = "syzygy";
  readonly supportedUrls = {};
  readonly modelId: string;
  #settings: SyzygyProviderSettings;

  constructor(modelId: string, settings: SyzygyProviderSettings) {
    this.modelId = modelId;
    this.#settings = settings;
  }

  doGenerate(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4GenerateResult> {
    return Promise.resolve(this.#turn(options));
  }

  doStream(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4StreamResult> {
    const turn = this.#turn(options);
    const parts: LanguageModelV4StreamPart[] = [
      { type: "stream-start", warnings: turn.warnings },
    ];
    for (const item of turn.content) {
      if (item.type === "text") {
        parts.push({ type: "text-start", id: "text-0" });
        // One delta per cited span: slice the text at each span's start.
        const starts = (item.citations ?? [])
          .map((c) => c.startIndex)
          .filter((n): n is number => n !== undefined);
        const cuts = [0, ...starts.filter((n) => n > 0), item.text.length];
        for (let i = 0; i + 1 < cuts.length; i++) {
          const delta = item.text.slice(cuts[i], cuts[i + 1]);
          if (delta) parts.push({ type: "text-delta", id: "text-0", delta });
        }
        parts.push({
          type: "text-end",
          id: "text-0",
          citations: item.citations,
        });
      } else if (item.type === "tool-call") {
        parts.push({
          type: "tool-input-start",
          id: item.toolCallId,
          toolName: item.toolName,
        });
        parts.push({
          type: "tool-input-delta",
          id: item.toolCallId,
          delta: item.input,
        });
        parts.push({ type: "tool-input-end", id: item.toolCallId });
        parts.push(item);
      }
    }
    parts.push({
      type: "finish",
      usage: turn.usage,
      finishReason: turn.finishReason,
      providerMetadata: turn.providerMetadata,
    });
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    return Promise.resolve({ stream });
  }

  #answerTurn(
    request: string,
    toolResults: ToolResultDoc[],
    options: LanguageModelV4CallOptions,
    inputTokens: number,
    warnings: SharedV4Warning[],
  ): Turn {
    let text = "";
    const citations: LanguageModelV4Citation[] = [];
    const documents: Record<string, string> = {};
    const answers: { id: string; strategy: string }[] = [];
    for (const result of toolResults) {
      if (text) text += "\n";
      const { strategy, parts } = this.#answerParts(
        request,
        result,
        options,
        documents,
      );
      answers.push({ id: result.id, strategy });
      for (const part of parts) {
        const startIndex = text.length;
        text += part.text;
        if (!part.source) continue;
        citations.push(
          citation(
            part.source.id,
            part.source.start,
            part.source.end,
            startIndex,
            part.text.length,
            part.text,
          ),
        );
      }
    }
    return {
      content: [{ type: "text", text, citations }],
      finishReason: { unified: "stop", raw: "tool-results" },
      usage: usage(inputTokens, tokenize(text).length),
      providerMetadata: {
        syzygy: {
          answeredFrom: toolResults.map((r) => r.id),
          answers,
          documents,
        },
      },
      warnings,
    };
  }

  /** One result's answer parts; `documents` collects what they cite. */
  #answerParts(
    request: string,
    result: ToolResultDoc,
    options: LanguageModelV4CallOptions,
    documents: Record<string, string>,
  ): { strategy: string; parts: AnswerPart[] } {
    const output = result.output;
    if (output.type !== "json") {
      // Text, content, errors and denials are copied whole.
      const text = renderOutput(output);
      documents[result.id] = text;
      return {
        strategy: output.type,
        parts: [
          { text, source: { id: result.id, start: 0, end: text.length } },
        ],
      };
    }
    const suffix = result.id.slice(`tool:${result.toolName}`.length); // "" or "#2"
    const tool = (options.tools ?? []).find(
      (t): t is LanguageModelV4FunctionTool =>
        t.type === "function" && t.name === result.toolName,
    );
    const own = (
      tool?.providerOptions?.syzygy as { answer?: unknown } | undefined
    )?.answer;
    const template =
      typeof own === "string"
        ? own
        : (this.#settings.answerTemplates?.[result.toolName] ??
          BUILT_IN_TEMPLATES[result.toolName]);
    const context: AnswerContext = {
      request,
      toolName: result.toolName,
      resultId: result.id,
      output: output.value,
      result: canonicalJson(output.value),
      input:
        result.input === undefined
          ? null
          : canonicalJson(result.input as JSONValue),
      inputId: `input:${result.toolName}${suffix}`,
      template,
      templateId: `template:${result.toolName}`,
    };
    const answered = answer(
      context,
      this.#settings.answerStrategies ?? DEFAULT_ANSWER_STRATEGIES,
    ) ?? { strategy: "none", parts: [] };
    documents[context.resultId] = context.result.text;
    if (context.input) documents[context.inputId] = context.input.text;
    if (template !== undefined) documents[context.templateId] = template;
    return answered;
  }

  #turn(options: LanguageModelV4CallOptions): Turn {
    const warnings = unsupportedSettings(options);
    const { request, context, toolResults, nonText } = readPrompt(options);
    if (nonText)
      warnings.push({ type: "unsupported", feature: "non-text message parts" });
    const inputTokens = tokenize(request).length;

    // Answer turn: copy the answer from the tool results.
    if (toolResults.length > 0) {
      return this.#answerTurn(
        request,
        toolResults,
        options,
        inputTokens,
        warnings,
      );
    }

    // Call turn: route to a tool when one fits.
    const tools = (options.tools ?? []).filter(
      (t): t is LanguageModelV4FunctionTool => t.type === "function",
    );
    if (tools.length !== (options.tools ?? []).length) {
      warnings.push({ type: "unsupported", feature: "provider-defined tools" });
    }
    const choice = options.toolChoice ?? { type: "auto" };
    if (tools.length > 0 && choice.type !== "none") {
      const routed = routeToolCall(request, tools, {
        engine: this.#settings.engine,
        toolParsers: this.#settings.toolParsers,
        routeStages: this.#settings.routeStages,
        onlyTool: choice.type === "tool" ? choice.toolName : undefined,
      });
      if (routed) {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: `call_${crypto.randomUUID()}`,
              toolName: routed.toolName,
              input: JSON.stringify(routed.input),
            },
          ],
          finishReason: { unified: "tool-calls", raw: routed.method },
          usage: usage(inputTokens, 0),
          providerMetadata: {
            syzygy: {
              method: routed.method,
              score: routed.score,
              arguments: routed.arguments,
              ...(routed.example ? { example: routed.example } : {}),
            },
          },
          warnings,
        };
      }
      if (choice.type === "required" || choice.type === "tool") {
        return refusal("no-tool-fits", inputTokens, warnings);
      }
    }

    // Otherwise continue the request from the corpus and the context.
    const result = this.#settings.engine.generate(request, {
      maxTokens: options.maxOutputTokens ?? this.#settings.maxTokens ?? 80,
      temperature: options.temperature,
      seed: options.seed,
      contextDocuments: context.length > 0 ? context : undefined,
    });
    if (result.refused)
      return refusal(result.stopReason, inputTokens, warnings);

    const citations: LanguageModelV4Citation[] = [];
    let cursor = 0;
    for (const span of result.spans) {
      const at = result.text.indexOf(span.text, cursor);
      const id = `${span.source.store}:${span.source.document}`;
      if (at >= 0) cursor = at + span.text.length;
      citations.push(
        citation(
          id,
          span.source.start,
          span.source.end,
          at >= 0 ? at : undefined,
          span.text.length,
          span.quote,
        ),
      );
    }
    return {
      content: [{ type: "text", text: result.text, citations }],
      finishReason: {
        unified:
          result.stopReason === "max-tokens" ||
          result.stopReason === "sentence-complete"
            ? "length"
            : "stop",
        raw: result.stopReason,
      },
      usage: usage(inputTokens, tokenize(result.text).length),
      providerMetadata: {
        syzygy: {
          spans: result.spans.map((s) => ({
            text: s.text,
            quote: s.quote,
            store: s.source.store,
            document: s.source.document,
            start: s.source.start,
            end: s.source.end,
            matchLength: s.matchLength,
            score: s.score,
            heads: { ...s.heads },
          })),
        },
      },
      warnings,
    };
  }
}

type ToolResultDoc = {
  id: string;
  toolName: string;
  output: LanguageModelV4ToolResultOutput;
  /** The call's input, from the assistant's tool-call part. */
  input: unknown;
};

/**
 * The request is the last user message. The system prompt and earlier
 * messages become context documents; tool results after the request are
 * what an answer turn copies from.
 */
function readPrompt(options: LanguageModelV4CallOptions): {
  request: string;
  context: SourceDocument[];
  toolResults: ToolResultDoc[];
  nonText: boolean;
} {
  const prompt = options.prompt;
  let last = -1;
  prompt.forEach((m, i) => {
    if (m.role === "user") last = i;
  });
  const context: SourceDocument[] = [];
  // Document ids must be unique: the engine looks a document up by id to copy
  // the gap between two of its spans. A repeat gets "#2", "#3", ...
  const seen = new Map<string, number>();
  const uniqueId = (id: string) => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id}#${n}`;
  };
  const toolResults: ToolResultDoc[] = [];
  const callInputs = new Map<string, unknown>();
  for (const message of prompt) {
    if (message.role !== "assistant") continue;
    for (const part of message.content)
      if (part.type === "tool-call")
        callInputs.set(part.toolCallId, part.input);
  }
  let request = "";
  let nonText = false;
  prompt.forEach((message, i) => {
    if (message.role === "system") {
      context.push({ id: uniqueId("system"), text: message.content });
      return;
    }
    if (message.role === "tool") {
      if (i > last) {
        for (const part of message.content) {
          if (part.type === "tool-result") {
            toolResults.push({
              id: uniqueId(`tool:${part.toolName}`),
              toolName: part.toolName,
              output: part.output,
              input: callInputs.get(part.toolCallId),
            });
          }
        }
      }
      return;
    }
    const texts: string[] = [];
    for (const part of message.content) {
      if (part.type === "text") texts.push(part.text);
      else if (part.type === "file") nonText = true;
    }
    const text = texts.join("\n");
    if (i === last) request = text;
    else if (i < last && text)
      context.push({ id: `${message.role}-${i}`, text });
  });
  return { request, context, toolResults, nonText };
}

/** A tool result as plain text: its `text` field, a string, or key: value lines. */
function renderOutput(output: LanguageModelV4ToolResultOutput): string {
  switch (output.type) {
    case "text":
      return output.value;
    case "error-text":
      return `error: ${output.value}`;
    case "error-json":
      return `error: ${JSON.stringify(output.value)}`;
    case "execution-denied":
      return `denied${output.reason ? `: ${output.reason}` : ""}`;
    case "content":
      return output.value
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("\n");
    case "json": {
      const value = output.value;
      if (typeof value === "string") return value;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const object = value as JSONObject;
        if (typeof object.text === "string") return object.text;
        return Object.entries(object)
          .map(
            ([key, v]) =>
              `${key}: ${typeof v === "string" ? v : JSON.stringify(v)}`,
          )
          .join("\n");
      }
      return JSON.stringify(value);
    }
  }
}

/**
 * A native citation. startIndex/endIndex locate the span in the generated
 * text; citedText is the exact source quote, `document.slice(start, end)`.
 * The two can differ in whitespace: the source may break a line where the
 * generated text has a space.
 */
function citation(
  id: string,
  start: number,
  end: number,
  startIndex: number | undefined,
  outputLength: number,
  quote: string,
): LanguageModelV4Citation {
  const document = id.slice(id.indexOf(":") + 1);
  return {
    source: {
      type: "source",
      sourceType: "document",
      id,
      mediaType: "text/plain",
      title: document,
      providerMetadata: { syzygy: { start, end } },
    },
    startIndex,
    endIndex: startIndex === undefined ? undefined : startIndex + outputLength,
    citedText: quote,
  };
}

function refusal(
  reason: string,
  inputTokens: number,
  warnings: SharedV4Warning[],
): Turn {
  return {
    content: [],
    finishReason: { unified: "other", raw: reason },
    usage: usage(inputTokens, 0),
    providerMetadata: { syzygy: { refused: true, reason } },
    warnings,
  };
}

function unsupportedSettings(
  options: LanguageModelV4CallOptions,
): SharedV4Warning[] {
  const warnings: SharedV4Warning[] = [];
  const settings = {
    stopSequences: options.stopSequences?.length,
    topP: options.topP,
    topK: options.topK,
    presencePenalty: options.presencePenalty,
    frequencyPenalty: options.frequencyPenalty,
  };
  for (const [feature, value] of Object.entries(settings)) {
    if (value !== undefined && value !== 0)
      warnings.push({ type: "unsupported", feature });
  }
  if (options.responseFormat?.type === "json") {
    warnings.push({
      type: "unsupported",
      feature: "responseFormat",
      details: "JSON output is not supported.",
    });
  }
  return warnings;
}

function usage(input: number, output: number): LanguageModelV4Usage {
  return {
    inputTokens: {
      total: input,
      noCache: input,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}
