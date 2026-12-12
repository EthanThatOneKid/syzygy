/**
 * Answers from tool results (#9). An answer is a list of parts, and every part
 * is copied from a document, so it can be cited by position:
 *
 * - `tool:<name>`: the result's canonical JSON (keys sorted, no spaces). A
 *   string value is cited by its characters inside the quotes.
 * - `input:<name>`: the call's input, as canonical JSON.
 * - `template:<name>`: the template, for its fixed words.
 *
 * Only formatting between copied parts (": ", line breaks) is uncited.
 *
 * Answers come from a chain of strategies; the first that answers wins. The
 * default chain is errors and refusals, the template, the `text` field, fields
 * named like the request, the first scalar, then `key: value` lines. Put your
 * own strategy in front: `answerStrategies: [mine, ...DEFAULT_ANSWER_STRATEGIES]`.
 */
import type { JSONValue } from "@ai-sdk/provider";
import { normalizedKeywords } from "./matching.ts";

export type AnswerPart = {
  text: string;
  /**
   * The document the text is copied from, and where. Null only for
   * formatting between copied parts (": ", a line break), which is not cited.
   */
  source: { id: string; start: number; end: number } | null;
};

export type AnswerContext = {
  request: string;
  toolName: string;
  /** The result document's id: "tool:<name>", or "tool:<name>#2" for a repeat. */
  resultId: string;
  output: JSONValue;
  result: CanonicalJson;
  input: CanonicalJson | null;
  inputId: string;
  /** The template for this tool, if any. */
  template: string | undefined;
  templateId: string;
};

export type AnswerStrategy = {
  name: string;
  answer: (context: AnswerContext) => AnswerPart[] | null;
};

/** Templates for syzygy's own tools. */
export const BUILT_IN_TEMPLATES: Record<string, string> = {
  exactMath: "{expression} = {exact}",
  synthesizeFunction: "{program}",
  searchCorpus: "{text}",
  verifiedCode: "{code}",
};

// Canonical JSON with the position of every value.

export type CanonicalJson = {
  text: string;
  /** Dotted path ("a.b.0") -> [start, end) of the value in `text`. */
  at: Map<string, [number, number]>;
  values: Map<string, JSONValue>;
};

export function canonicalJson(value: JSONValue): CanonicalJson {
  const at = new Map<string, [number, number]>();
  const values = new Map<string, JSONValue>();
  let text = "";
  const write = (v: JSONValue, path: string) => {
    const start = text.length;
    if (Array.isArray(v)) {
      text += "[";
      v.forEach((item, i) => {
        if (i > 0) text += ",";
        write(item, join(path, String(i)));
      });
      text += "]";
    } else if (v !== null && typeof v === "object") {
      const o = v as Record<string, JSONValue | undefined>;
      text += "{";
      Object.keys(v)
        .filter((k) => o[k] !== undefined)
        .sort()
        .forEach((k, i) => {
          if (i > 0) text += ",";
          text += `${JSON.stringify(k)}:`;
          write(o[k] as JSONValue, join(path, k));
        });
      text += "}";
    } else text += JSON.stringify(v);
    if (path === "") return;
    // A string is cited by its characters, inside the quotes.
    at.set(
      path,
      typeof v === "string"
        ? [start + 1, text.length - 1]
        : [start, text.length],
    );
    values.set(path, v);
  };
  write(value, "");
  return { text, at, values };
}

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

/** A value as answer text: a string as is, anything else as JSON. */
export function valueText(value: JSONValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The part for a value at `path`, cited in its document; null when absent. */
function valuePart(
  doc: CanonicalJson | null,
  id: string,
  path: string,
): AnswerPart | null {
  const value = doc?.values.get(path);
  if (!doc || value === undefined || value === null || value === "")
    return null;
  const [start, end] = doc.at.get(path)!;
  // A string with escapes is cited by its JSON form's span; the text is the value.
  return { text: valueText(value), source: { id, start, end } };
}

const fixed = (text: string, id: string, start: number): AnswerPart => ({
  text,
  source: { id, start, end: start + text.length },
});

/** "key: value" lines, each key and separator cited in the result JSON. */
function lines(context: AnswerContext, paths: string[]): AnswerPart[] | null {
  const parts: AnswerPart[] = [];
  for (const path of paths) {
    const value = valuePart(context.result, context.resultId, path);
    if (!value) continue;
    // The key is copied from the result too: it is the text just before the value.
    const key = context.result.text.lastIndexOf(
      `${JSON.stringify(path)}:`,
      value.source!.start,
    );
    if (parts.length) parts.push({ text: "\n", source: null });
    parts.push(
      fixed(path, context.resultId, key + 1),
      { text: ": ", source: null },
      value,
    );
  }
  return parts.length ? parts : null;
}

const topLevel = (doc: CanonicalJson) =>
  [...doc.values.keys()].filter((p) => !p.includes("."));
const isScalar = (v: JSONValue | undefined) =>
  v !== null && v !== undefined && typeof v !== "object";

// The default strategies, in order.

/** An error or a refusal is answered as what it is, never templated. */
export const failureAnswer: AnswerStrategy = {
  name: "failure",
  answer: (c) => {
    const o = c.output as Record<string, JSONValue> | null;
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    if (o.refused === true) return lines(c, ["refused", "reason"]);
    if (typeof o.error === "string") return lines(c, ["error"]);
    return null;
  },
};

/**
 * A template: fixed words with {placeholders}. A placeholder is a dotted path
 * into the result, or `input.<path>` into the call's input. Any placeholder
 * without a value drops the template.
 */
export const templateAnswer: AnswerStrategy = {
  name: "template",
  answer: (c) => {
    if (!c.template) return null;
    const parts: AnswerPart[] = [];
    let last = 0;
    for (const m of c.template.matchAll(/\{([^{}]+)\}/g)) {
      if (m.index! > last)
        parts.push(fixed(c.template.slice(last, m.index), c.templateId, last));
      const path = m[1].trim();
      const part = path.startsWith("input.")
        ? valuePart(c.input, c.inputId, path.slice("input.".length))
        : valuePart(c.result, c.resultId, path);
      if (!part) return null;
      parts.push(part);
      last = m.index! + m[0].length;
    }
    if (last < c.template.length)
      parts.push(fixed(c.template.slice(last), c.templateId, last));
    return parts.length ? parts : null;
  },
};

export const textFieldAnswer: AnswerStrategy = {
  name: "text field",
  answer: (c) => {
    const part =
      typeof c.result.values.get("text") === "string"
        ? valuePart(c.result, c.resultId, "text")
        : null;
    return part ? [part] : null;
  },
};

/** Fields whose names share words with the request: "what's the temperature" -> temperature. */
export const relevantFieldsAnswer: AnswerStrategy = {
  name: "relevant fields",
  answer: (c) => {
    const words = normalizedKeywords(c.request);
    const paths = topLevel(c.result).filter(
      (p) =>
        isScalar(c.result.values.get(p)) &&
        [
          ...normalizedKeywords(
            p.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "),
          ),
        ].some((w) => words.has(w)),
    );
    if (paths.length === 0) return null;
    if (paths.length === 1) {
      const part = valuePart(c.result, c.resultId, paths[0]);
      return part ? [part] : null;
    }
    return lines(c, paths);
  },
};

export const firstScalarAnswer: AnswerStrategy = {
  name: "first scalar",
  answer: (c) => {
    if (!c.output || typeof c.output !== "object" || Array.isArray(c.output))
      return null;
    const path = topLevel(c.result).find((p) =>
      isScalar(c.result.values.get(p)),
    );
    const part =
      path === undefined ? null : valuePart(c.result, c.resultId, path);
    return part ? [part] : null;
  },
};

export const keyValueAnswer: AnswerStrategy = {
  name: "key: value",
  answer: (c) => {
    if (
      c.output !== null &&
      typeof c.output === "object" &&
      !Array.isArray(c.output)
    ) {
      return lines(c, topLevel(c.result));
    }
    // A string, number or list: the whole result.
    const text = valueText(c.output);
    const start = typeof c.output === "string" ? 1 : 0;
    return [
      {
        text,
        source: {
          id: c.resultId,
          start,
          end: start + c.result.text.length - 2 * start,
        },
      },
    ];
  },
};

export const DEFAULT_ANSWER_STRATEGIES: AnswerStrategy[] = [
  failureAnswer,
  templateAnswer,
  textFieldAnswer,
  relevantFieldsAnswer,
  firstScalarAnswer,
  keyValueAnswer,
];

/** The first strategy's answer, and which strategy gave it. */
export function answer(
  context: AnswerContext,
  strategies: AnswerStrategy[] = DEFAULT_ANSWER_STRATEGIES,
): { strategy: string; parts: AnswerPart[] } | null {
  for (const strategy of strategies) {
    const parts = strategy.answer(context);
    if (parts && parts.length) return { strategy: strategy.name, parts };
  }
  return null;
}
