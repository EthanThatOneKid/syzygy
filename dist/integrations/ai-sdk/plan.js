import { canonicalJson, valueText } from "./answers.js";
import { routeToolCall } from "./router.js";
/** Where a request may be split: separators between asks, never inside one. */
const BOUNDARY = /\s*;\s*|(?<=[?!])\s+|,?\s+(?:and\s+(?:also|then)|then|and)\s+|,\s*then\s+/gi;
/** Words that refer back to the part before. */
const REFERENCE = /\b(?:the (?:result|answer)|that|this|it)\b(?!['’])/gi;
/**
 * Result fields a later call may copy, in order, for syzygy's own tools. A
 * tool can declare its own with `providerOptions.syzygy.result`.
 */
export const BUILT_IN_RESULT_PATHS = {
    exactMath: ["exact", "decimal"],
};
/** Split a request into parts with their calls; null when it is one ask. */
export function planCalls(request, tools, options) {
    const boundaries = [...request.matchAll(BOUNDARY)].map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
    }));
    if (boundaries.length === 0)
        return null;
    const routes = new Map();
    const route = (start, end) => {
        const key = `${start}:${end}`;
        if (!routes.has(key)) {
            const call = routeToolCall(request.slice(start, end), tools, options);
            routes.set(key, call && shift(call, start));
        }
        return routes.get(key);
    };
    const part = (s, e, first) => {
        const raw = request.slice(s, e);
        const start = s + (raw.length - raw.trimStart().length);
        const end = e - (raw.length - raw.trimEnd().length);
        if (!/\w/.test(request.slice(start, end)))
            return null;
        const text = request.slice(start, end);
        const call = route(start, end);
        // Any two words the corpus holds would pass coverage, so a part needs more.
        if (call && call.method !== "coverage")
            return { start, end, text, call };
        if (first)
            return null;
        const references = [...text.matchAll(REFERENCE)];
        if (references.length !== 1)
            return null;
        const at = start + references[0].index;
        const reference = {
            start: at,
            end: at + references[0][0].length,
            text: references[0][0],
        };
        return { start, end, text, call: null, reference };
    };
    const memo = new Map();
    const splitFrom = (s, first) => {
        const key = `${s}:${first}`;
        if (memo.has(key))
            return memo.get(key);
        // A boundary inside an argument of the rest's own call is part of that ask.
        const whole = route(s, request.length);
        let found = null;
        for (const b of boundaries) {
            if (b.start <= s || (whole && crosses(whole, b)))
                continue;
            const left = part(s, b.start, first);
            if (!left)
                continue;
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
export function chainCall(request, part, earlier, tools, options) {
    const reference = part.reference;
    if (!reference)
        return null;
    for (const value of resultValues(earlier, tools)) {
        const before = request.slice(part.start, reference.start);
        const after = request.slice(reference.end, part.end);
        const text = before + value.text + after;
        const call = routeToolCall(text, tools, options);
        if (!call)
            continue;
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
            const whole = arg.start <= sub[0] &&
                arg.end >= sub[1] &&
                (input === value.value ||
                    (typeof input === "string" && input.includes(value.text)));
            if (!whole) {
                valid = false;
                break;
            }
            usesValue = true;
            if (arg.start < sub[0] || arg.end > sub[1])
                usesRequest = true;
        }
        if (!valid || !usesValue || !usesRequest)
            continue;
        // Positions point at the request; the reference stands for the value.
        const toRequest = (n) => n <= sub[0]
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
function resultValues(earlier, tools) {
    const doc = canonicalJson(earlier.output);
    const tool = tools.find((t) => t.name === earlier.toolName);
    const declared = tool?.providerOptions?.syzygy?.result;
    const output = earlier.output;
    if (output === null || typeof output !== "object") {
        const text = valueText(output);
        const start = typeof output === "string" ? 1 : 0;
        return text && output !== null
            ? [{ value: output, text, start, end: doc.text.length - start }]
            : [];
    }
    if (Array.isArray(output))
        return [];
    const object = output;
    if (object.refused === true || "error" in object)
        return [];
    const paths = typeof declared === "string"
        ? [declared]
        : Array.isArray(declared)
            ? declared.filter((p) => typeof p === "string")
            : (BUILT_IN_RESULT_PATHS[earlier.toolName] ??
                (() => {
                    const scalars = [...doc.values.keys()].filter((p) => !p.includes(".") && isScalar(doc.values.get(p)));
                    return scalars.length === 1 ? scalars : [];
                })());
    const values = [];
    for (const path of paths) {
        const value = doc.values.get(path);
        if (!isScalar(value))
            continue;
        const text = valueText(value);
        if (!text)
            continue;
        const [start, end] = doc.at.get(path);
        values.push({ value: value, text, start, end });
    }
    return values;
}
const isScalar = (v) => v !== null && v !== undefined && typeof v !== "object";
/** Does a call's argument or example match cover any of the separator? */
function crosses(call, b) {
    const spans = [...call.arguments];
    if (call.example)
        spans.push(call.example);
    return spans.some((s) => s.start < b.end && s.end > b.start);
}
/** A call routed on a slice, with positions moved to the whole request. */
function shift(call, offset) {
    if (offset === 0)
        return call;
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
