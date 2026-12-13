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
import { chainCall, type PlanPart, planCalls } from "./plan.ts";
import {
  type RouteOptions,
  type RoutedCall,
  type RouteStage,
  routeToolCall,
  type ToolParser,
} from "./router.ts";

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
    toolResults: (ToolResultDoc & { request?: string })[],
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
        result.request ?? request,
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

  /** A step of tool calls, with each call's routing in the metadata. */
  #callTurn(
    calls: { call: RoutedCall; part?: PlanPart }[],
    raw: string,
    inputTokens: number,
    warnings: SharedV4Warning[],
    extra: JSONObject = {},
  ): Turn {
    const ids = calls.map(() => `call_${crypto.randomUUID()}`);
    const routing = (call: RoutedCall) => ({
      method: call.method,
      score: call.score,
      arguments: call.arguments,
      ...(call.example ? { example: call.example } : {}),
    });
    return {
      content: calls.map(({ call }, i) => ({
        type: "tool-call",
        toolCallId: ids[i],
        toolName: call.toolName,
        input: JSON.stringify(call.input),
      })),
      finishReason: { unified: "tool-calls", raw },
      usage: usage(inputTokens, 0),
      providerMetadata: {
        syzygy: {
          // The first call's routing, as before #13; every call is in `calls`.
          ...routing(calls[0].call),
          calls: calls.map(({ call, part }, i) => ({
            toolCallId: ids[i],
            toolName: call.toolName,
            ...routing(call),
            ...(part ? { part: { start: part.start, end: part.end } } : {}),
          })),
          ...extra,
        },
      },
      warnings,
    };
  }

  #turn(options: LanguageModelV4CallOptions): Turn {
    const warnings = unsupportedSettings(options);
    const { request, context, toolResults, steps, nonText } =
      readPrompt(options);
    if (nonText)
      warnings.push({ type: "unsupported", feature: "non-text message parts" });
    const inputTokens = tokenize(request).length;
    const tools = (options.tools ?? []).filter(
      (t): t is LanguageModelV4FunctionTool => t.type === "function",
    );
    const choice = options.toolChoice ?? { type: "auto" };
    const canCall = tools.length > 0 && choice.type !== "none";
    const routeOptions: RouteOptions = {
      engine: this.#settings.engine,
      toolParsers: this.#settings.toolParsers,
      routeStages: this.#settings.routeStages,
      onlyTool: choice.type === "tool" ? choice.toolName : undefined,
    };

    // After tool results: make the next chained call, or answer from them.
    if (toolResults.length > 0) {
      const plan = canCall ? planCalls(request, tools, routeOptions) : null;
      const done = plan && followPlan(plan, steps);
      if (!plan || !done) {
        return this.#answerTurn(
          request,
          toolResults,
          options,
          inputTokens,
          warnings,
        );
      }
      const waiting = plan.findIndex((_, i) => !done.has(i));
      const earlier =
        waiting > 0
          ? toolResults.find((r) => r.toolCallId === done.get(waiting - 1))
          : undefined;
      if (earlier?.output.type === "json") {
        const call = chainCall(
          request,
          plan[waiting],
          {
            id: earlier.id,
            toolName: earlier.toolName,
            output: earlier.output.value,
          },
          tools,
          routeOptions,
        );
        if (call) {
          return this.#callTurn(
            [{ call, part: plan[waiting] }],
            "chained",
            inputTokens,
            warnings,
            {
              documents: {
                [earlier.id]: canonicalJson(earlier.output.value).text,
              },
            },
          );
        }
      }
      // Answer each part from its own result, in request order.
      const partOf = new Map([...done].map(([i, id]) => [id, i]));
      const ordered = toolResults
        .map((r) => ({ ...r, index: partOf.get(r.toolCallId) ?? plan.length }))
        .sort((a, b) => a.index - b.index)
        .map(({ index, ...r }) => ({ ...r, request: plan[index]?.text }));
      return this.#answerTurn(request, ordered, options, inputTokens, warnings);
    }

    // Call turn: one call per ask when the request splits, else one call.
    if (tools.length !== (options.tools ?? []).length) {
      warnings.push({ type: "unsupported", feature: "provider-defined tools" });
    }
    if (canCall) {
      const plan = planCalls(request, tools, routeOptions);
      if (plan) {
        const calls = plan.flatMap((part) =>
          part.call ? [{ call: part.call, part }] : [],
        );
        const waiting = plan
          .filter((part) => part.reference)
          .map((part) => ({
            start: part.start,
            end: part.end,
            reference: part.reference!,
          }));
        return this.#callTurn(
          calls,
          calls.length > 1 ? "parallel" : calls[0].call.method,
          inputTokens,
          warnings,
          waiting.length ? { waiting } : {},
        );
      }
      const routed = routeToolCall(request, tools, routeOptions);
      if (routed) {
        return this.#callTurn(
          [{ call: routed }],
          routed.method,
          inputTokens,
          warnings,
        );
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
  toolCallId: string;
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
  /** The tool calls of each assistant step after the request. */
  steps: { toolCallId: string; toolName: string }[][];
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
  const steps: { toolCallId: string; toolName: string }[][] = [];
  prompt.forEach((message, i) => {
    if (message.role !== "assistant" || i < last) return;
    const calls = message.content.flatMap((part) =>
      part.type === "tool-call"
        ? [{ toolCallId: part.toolCallId, toolName: part.toolName }]
        : [],
    );
    if (calls.length) steps.push(calls);
  });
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
              toolCallId: part.toolCallId,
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
  return { request, context, toolResults, steps, nonText };
}

/**
 * Which part each earlier step's call belongs to, by part index. The first
 * step holds the parts with their own calls, in order; each later step holds
 * one waiting part's call. Null when the steps don't follow the plan, such as
 * calls another model made.
 */
function followPlan(
  plan: PlanPart[],
  steps: { toolCallId: string; toolName: string }[][],
): Map<number, string> | null {
  const own = plan.flatMap((part, i) => (part.call ? [i] : []));
  const waiting = plan.flatMap((part, i) => (part.call ? [] : [i]));
  const [first, ...chained] = steps;
  if (!first || first.length !== own.length) return null;
  if (chained.length > waiting.length) return null;
  const done = new Map<number, string>();
  for (const [k, i] of own.entries()) {
    if (first[k].toolName !== plan[i].call!.toolName) return null;
    done.set(i, first[k].toolCallId);
  }
  for (const [k, step] of chained.entries()) {
    if (step.length !== 1) return null;
    done.set(waiting[k], step[0].toolCallId);
  }
  return done;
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
