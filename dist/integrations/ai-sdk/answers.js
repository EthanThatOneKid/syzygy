import { normalizedKeywords } from "./matching.js";
/** Templates for syzygy's own tools. */
export const BUILT_IN_TEMPLATES = {
    exactMath: "{expression} = {exact}",
    synthesizeFunction: "{program}",
    searchCorpus: "{text}",
    verifiedCode: "{code}",
};
export function canonicalJson(value) {
    const at = new Map();
    const values = new Map();
    let text = "";
    const write = (v, path) => {
        const start = text.length;
        if (Array.isArray(v)) {
            text += "[";
            v.forEach((item, i) => {
                if (i > 0)
                    text += ",";
                write(item, join(path, String(i)));
            });
            text += "]";
        }
        else if (v !== null && typeof v === "object") {
            const o = v;
            text += "{";
            Object.keys(v)
                .filter((k) => o[k] !== undefined)
                .sort()
                .forEach((k, i) => {
                if (i > 0)
                    text += ",";
                text += `${JSON.stringify(k)}:`;
                write(o[k], join(path, k));
            });
            text += "}";
        }
        else
            text += JSON.stringify(v);
        if (path === "")
            return;
        // A string is cited by its characters, inside the quotes.
        at.set(path, typeof v === "string"
            ? [start + 1, text.length - 1]
            : [start, text.length]);
        values.set(path, v);
    };
    write(value, "");
    return { text, at, values };
}
const join = (path, key) => (path ? `${path}.${key}` : key);
/** A value as answer text: a string as is, anything else as JSON. */
export function valueText(value) {
    return typeof value === "string" ? value : JSON.stringify(value);
}
/** The part for a value at `path`, cited in its document; null when absent. */
function valuePart(doc, id, path) {
    const value = doc?.values.get(path);
    if (!doc || value === undefined || value === null || value === "")
        return null;
    const [start, end] = doc.at.get(path);
    // A string with escapes is cited by its JSON form's span; the text is the value.
    return { text: valueText(value), source: { id, start, end } };
}
const fixed = (text, id, start) => ({
    text,
    source: { id, start, end: start + text.length },
});
/** "key: value" lines, each key and separator cited in the result JSON. */
function lines(context, paths) {
    const parts = [];
    for (const path of paths) {
        const value = valuePart(context.result, context.resultId, path);
        if (!value)
            continue;
        // The key is copied from the result too: it is the text just before the value.
        const key = context.result.text.lastIndexOf(`${JSON.stringify(path)}:`, value.source.start);
        if (parts.length)
            parts.push({ text: "\n", source: null });
        parts.push(fixed(path, context.resultId, key + 1), { text: ": ", source: null }, value);
    }
    return parts.length ? parts : null;
}
const topLevel = (doc) => [...doc.values.keys()].filter((p) => !p.includes("."));
const isScalar = (v) => v !== null && v !== undefined && typeof v !== "object";
// The default strategies, in order.
/** An error or a refusal is answered as what it is, never templated. */
export const failureAnswer = {
    name: "failure",
    answer: (c) => {
        const o = c.output;
        if (!o || typeof o !== "object" || Array.isArray(o))
            return null;
        if (o.refused === true)
            return lines(c, ["refused", "reason"]);
        if (typeof o.error === "string")
            return lines(c, ["error"]);
        return null;
    },
};
/**
 * A template: fixed words with {placeholders}. A placeholder is a dotted path
 * into the result, or `input.<path>` into the call's input. Any placeholder
 * without a value drops the template.
 */
export const templateAnswer = {
    name: "template",
    answer: (c) => {
        if (!c.template)
            return null;
        const parts = [];
        let last = 0;
        for (const m of c.template.matchAll(/\{([^{}]+)\}/g)) {
            if (m.index > last)
                parts.push(fixed(c.template.slice(last, m.index), c.templateId, last));
            const path = m[1].trim();
            const part = path.startsWith("input.")
                ? valuePart(c.input, c.inputId, path.slice("input.".length))
                : valuePart(c.result, c.resultId, path);
            if (!part)
                return null;
            parts.push(part);
            last = m.index + m[0].length;
        }
        if (last < c.template.length)
            parts.push(fixed(c.template.slice(last), c.templateId, last));
        return parts.length ? parts : null;
    },
};
export const textFieldAnswer = {
    name: "text field",
    answer: (c) => {
        const part = typeof c.result.values.get("text") === "string"
            ? valuePart(c.result, c.resultId, "text")
            : null;
        return part ? [part] : null;
    },
};
/** Fields whose names share words with the request: "what's the temperature" -> temperature. */
export const relevantFieldsAnswer = {
    name: "relevant fields",
    answer: (c) => {
        const words = normalizedKeywords(c.request);
        const paths = topLevel(c.result).filter((p) => isScalar(c.result.values.get(p)) &&
            [
                ...normalizedKeywords(p.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")),
            ].some((w) => words.has(w)));
        if (paths.length === 0)
            return null;
        if (paths.length === 1) {
            const part = valuePart(c.result, c.resultId, paths[0]);
            return part ? [part] : null;
        }
        return lines(c, paths);
    },
};
export const firstScalarAnswer = {
    name: "first scalar",
    answer: (c) => {
        if (!c.output || typeof c.output !== "object" || Array.isArray(c.output))
            return null;
        const path = topLevel(c.result).find((p) => isScalar(c.result.values.get(p)));
        const part = path === undefined ? null : valuePart(c.result, c.resultId, path);
        return part ? [part] : null;
    },
};
export const keyValueAnswer = {
    name: "key: value",
    answer: (c) => {
        if (c.output !== null &&
            typeof c.output === "object" &&
            !Array.isArray(c.output)) {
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
export const DEFAULT_ANSWER_STRATEGIES = [
    failureAnswer,
    templateAnswer,
    textFieldAnswer,
    relevantFieldsAnswer,
    firstScalarAnswer,
    keyValueAnswer,
];
/** The first strategy's answer, and which strategy gave it. */
export function answer(context, strategies = DEFAULT_ANSWER_STRATEGIES) {
    for (const strategy of strategies) {
        const parts = strategy.answer(context);
        if (parts && parts.length)
            return { strategy: strategy.name, parts };
    }
    return null;
}
