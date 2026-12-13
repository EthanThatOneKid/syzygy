/**
 * Several tool calls for one request (#13).
 *
 * Parallel: a request is split at clear boundaries (";", "?" or "!" between
 * sentences, "and", "and also", "and then", "then"). Each part is routed on its
 * own, and every part's call goes out in the same step. A split is kept only
 * when every part routes, so "convert 10 km to miles and tell me a joke"
 * stays one call. A boundary inside an argument of the whole request's call is
 * never split: "add 2 and 3" stays one call.
 *
 * Chained: a later part that doesn't route alone but refers back to the part
 * before it ("it", "that", "this", "the result", "the answer") waits for that
 * part's result. The reference is replaced by a value copied from the result,
 * and the part is routed again. The call is kept only when an argument holds
 * the copied value whole and another argument comes from the request's own
 * words. The copied value is cited as `tool:<name>`.
 */
import type {
  JSONObject,
  JSONValue,
  LanguageModelV4FunctionTool,
} from "@ai-sdk/provider";
import { canonicalJson, valueText } from "./answers.ts";
import { type RouteOptions, type RoutedCall, routeToolCall } from "./router.ts";

export type PlanPart = {
  /** [start, end) of the part in the request. */
  start: number;
  end: number;
  text: string;
  /** The part's own call, or null for a part that waits for the part before it. */
  call: RoutedCall | null;
  /** For a waiting part: the phrase that refers back, in the request. */
  reference?: { start: number; end: number; text: string };
};

/** A tool result a later part can copy from. */
export type EarlierResult = {
  /** Its document id: "tool:<name>", or "tool:<name>#2" for a repeat. */
  id: string;
  toolName: string;
  output: JSONValue;
};

/** Where a request may be split: separators between asks, never inside one. */
const BOUNDARY =
  /\s*;\s*|(?<=[?!])\s+|,?\s+(?:and\s+(?:also|then)|then|and)\s+|,\s*then\s+/gi;

/** Words that refer back to the part before. */
const REFERENCE = /\b(?:the (?:result|answer)|that|this|it)\b(?!['’])/gi;

/**
 * Result fields a later call may copy, in order, for syzygy's own tools. A
 * tool can declare its own with `providerOptions.syzygy.result`.
 */
export const BUILT_IN_RESULT_PATHS: Record<string, string[]> = {
  exactMath: ["exact", "decimal"],
};

/** Split a request into parts with their calls; null when it is one ask. */
export function planCalls(
  request: string,
  tools: LanguageModelV4FunctionTool[],
  options: RouteOptions,
): PlanPart[] | null {
  const boundaries = [...request.matchAll(BOUNDARY)].map((m) => ({
    start: m.index!,
    end: m.index! + m[0].length,
  }));
  if (boundaries.length === 0) return null;

  const routes = new Map<string, RoutedCall | null>();
  const route = (start: number, end: number): RoutedCall | null => {
    const key = `${start}:${end}`;
    if (!routes.has(key)) {
      const call = routeToolCall(request.slice(start, end), tools, options);
      routes.set(key, call && shift(call, start));
    }
    return routes.get(key)!;
  };

  const part = (s: number, e: number, first: boolean): PlanPart | null => {
    const raw = request.slice(s, e);
    const start = s + (raw.length - raw.trimStart().length);
    const end = e - (raw.length - raw.trimEnd().length);
    if (!/\w/.test(request.slice(start, end))) return null;
    const text = request.slice(start, end);
    const call = route(start, end);
    // Any two words the corpus holds would pass coverage, so a part needs more.
    if (call && call.method !== "coverage") return { start, end, text, call };
    if (first) return null;
    const references = [...text.matchAll(REFERENCE)];
    if (references.length !== 1) return null;
    const at = start + references[0].index!;
    const reference = {
      start: at,
      end: at + references[0][0].length,
      text: references[0][0],
    };
    return { start, end, text, call: null, reference };
  };

  const memo = new Map<string, PlanPart[] | null>();
  const splitFrom = (s: number, first: boolean): PlanPart[] | null => {
    const key = `${s}:${first}`;
    if (memo.has(key)) return memo.get(key)!;
    // A boundary inside an argument of the rest's own call is part of that ask.
    const whole = route(s, request.length);
    let found: PlanPart[] | null = null;
    for (const b of boundaries) {
      if (b.start <= s || (whole && crosses(whole, b))) continue;
      const left = part(s, b.start, first);
      if (!left) continue;
      const rest = splitFrom(b.end, false);
      if (rest) {
        found = [left, ...rest];
        break;
      }
    }
    if (!found) {
      const single = part(s, request.length, first);
      found = single ? [single] : null;
    }
    memo.set(key, found);
    return found;
  };

  const parts = splitFrom(0, true);
  return parts && parts.length >= 2 ? parts : null;
}

/**
 * Route a waiting part with its reference replaced by a value copied from the
 * earlier result. Null when no value gives a call that uses it whole and also
 * reads the request's own words.
 */
export function chainCall(
  request: string,
  part: PlanPart,
  earlier: EarlierResult,
  tools: LanguageModelV4FunctionTool[],
  options: RouteOptions,
): RoutedCall | null {
  const reference = part.reference;
  if (!reference) return null;
  for (const value of resultValues(earlier, tools)) {
    const before = request.slice(part.start, reference.start);
    const after = request.slice(reference.end, part.end);
    const text = before + value.text + after;
    const call = routeToolCall(text, tools, options);
    if (!call) continue;
    const sub = [before.length, before.length + value.text.length];
    let usesValue = false;
    let usesRequest = false;
    let valid = true;
    for (const arg of call.arguments) {
      if (arg.end <= sub[0] || arg.start >= sub[1]) {
        usesRequest = true;
        continue;
      }
      const input = call.input[arg.name];
      const whole =
        arg.start <= sub[0] &&
        arg.end >= sub[1] &&
        (input === value.value ||
          (typeof input === "string" && input.includes(value.text)));
      if (!whole) {
        valid = false;
        break;
      }
      usesValue = true;
      if (arg.start < sub[0] || arg.end > sub[1]) usesRequest = true;
    }
    if (!valid || !usesValue || !usesRequest) continue;
    // Positions point at the request; the reference stands for the value.
    const toRequest = (n: number) =>
      n <= sub[0]
        ? part.start + n
        : part.start + n - value.text.length + reference.text.length;
    return {
      ...call,
      arguments: call.arguments.map((arg) => {
        const mapped = {
          ...arg,
          start: toRequest(arg.start),
          end: toRequest(arg.end),
        };
        return arg.end <= sub[0] || arg.start >= sub[1]
          ? mapped
          : {
              ...mapped,
              from: {
                id: earlier.id,
                start: value.start,
                end: value.end,
                text: value.text,
              },
            };
      }),
      ...(call.example
        ? {
            example: {
              ...call.example,
              start: toRequest(call.example.start),
              end: toRequest(call.example.end),
            },
          }
        : {}),
    };
  }
  return null;
}

/**
 * Values a later call may copy from a result: the tool's declared fields in
 * order, else the result itself when it is a scalar, else its only scalar
 * field. Anything else is ambiguous, so nothing is copied.
 */
function resultValues(
  earlier: EarlierResult,
  tools: LanguageModelV4FunctionTool[],
): { value: JSONValue; text: string; start: number; end: number }[] {
  const doc = canonicalJson(earlier.output);
  const tool = tools.find((t) => t.name === earlier.toolName);
  const declared = (
    tool?.providerOptions?.syzygy as { result?: unknown } | undefined
  )?.result;
  const output = earlier.output;
  if (output === null || typeof output !== "object") {
    const text = valueText(output);
    const start = typeof output === "string" ? 1 : 0;
    return text && output !== null
      ? [{ value: output, text, start, end: doc.text.length - start }]
      : [];
  }
  if (Array.isArray(output)) return [];
  const object = output as JSONObject;
  if (object.refused === true || "error" in object) return [];
  const paths =
    typeof declared === "string"
      ? [declared]
      : Array.isArray(declared)
        ? declared.filter((p): p is string => typeof p === "string")
        : (BUILT_IN_RESULT_PATHS[earlier.toolName] ??
          (() => {
            const scalars = [...doc.values.keys()].filter(
              (p) => !p.includes(".") && isScalar(doc.values.get(p)),
            );
            return scalars.length === 1 ? scalars : [];
          })());
  const values = [];
  for (const path of paths) {
    const value = doc.values.get(path);
    if (!isScalar(value)) continue;
    const text = valueText(value!);
    if (!text) continue;
    const [start, end] = doc.at.get(path)!;
    values.push({ value: value!, text, start, end });
  }
  return values;
}

const isScalar = (v: JSONValue | undefined) =>
  v !== null && v !== undefined && typeof v !== "object";

/** Does a call's argument or example match cover any of the separator? */
function crosses(call: RoutedCall, b: { start: number; end: number }): boolean {
  const spans: { start: number; end: number }[] = [...call.arguments];
  if (call.example) spans.push(call.example);
  return spans.some((s) => s.start < b.end && s.end > b.start);
}

/** A call routed on a slice, with positions moved to the whole request. */
function shift(call: RoutedCall, offset: number): RoutedCall {
  if (offset === 0) return call;
  return {
    ...call,
    arguments: call.arguments.map((a) => ({
      ...a,
      start: a.start + offset,
      end: a.end + offset,
    })),
    ...(call.example
      ? {
          example: {
            ...call.example,
            start: call.example.start + offset,
            end: call.example.end + offset,
          },
        }
      : {}),
  };
}
