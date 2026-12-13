import { keywords, tokenize } from "../../mod.js";
import { normalizedKeywords, normalizeWord, pickEnums, toolAliases, } from "./matching.js";
import { ExampleIndex, toolExamples } from "./examples.js";
import { readerParser } from "./rewrite.js";
import { MATH_READER, SYNTH_READER } from "./rules.js";
/** Parsers for syzygy's own tools (integrations/ai-sdk/tools.ts). */
export const BUILT_IN_PARSERS = {
    exactMath: readerParser("expression", MATH_READER),
    synthesizeFunction: readerParser("examples", SYNTH_READER),
};
/** Parsers: a tool with a parser runs it. The longest parse wins. */
export const parserStage = {
    name: "parsers",
    route: (request, tools, options) => {
        const parsers = { ...BUILT_IN_PARSERS, ...options.toolParsers };
        let best = null;
        for (const tool of tools) {
            const parsed = parsers[tool.name]?.(request);
            if (!parsed)
                continue;
            const length = parsed.arguments.reduce((sum, a) => sum + a.end - a.start, 0);
            if (!best || length > best.score)
                best = {
                    toolName: tool.name,
                    method: "parser",
                    score: length,
                    ...parsed,
                };
        }
        return best;
    },
};
const exampleIndexes = new Map();
/** The example index for these tools, cached by their examples. */
function exampleIndex(tools) {
    const key = JSON.stringify(tools.map((t) => [t.name, toolExamples(t)]));
    let index = exampleIndexes.get(key);
    if (!index) {
        if (exampleIndexes.size >= 32)
            exampleIndexes.delete(exampleIndexes.keys().next().value);
        index = new ExampleIndex(tools);
        exampleIndexes.set(key, index);
    }
    return index;
}
/**
 * Examples (#12): the example sharing the longest run of words with the
 * request wins, if the request text under its blanks fills the tool's
 * required arguments. Tools without examples are left to the next stage.
 */
export const exampleStage = {
    name: "examples",
    route: (request, tools, options) => {
        const withExamples = tools.filter((t) => toolExamples(t).length > 0);
        if (withExamples.length === 0)
            return null;
        for (const match of exampleIndex(withExamples).matches(request)) {
            const tool = withExamples.find((t) => t.name === match.example.tool);
            const filled = fillFromSchema(request, tool, options.engine, match.regions);
            if (!filled)
                continue;
            return {
                toolName: tool.name,
                method: "example",
                score: match.length,
                ...filled.call,
                example: {
                    id: match.example.id,
                    text: match.example.text,
                    start: match.start,
                    end: match.end,
                },
            };
        }
        return null;
    },
};
/**
 * Schema: tools without parsers, scored by the keywords they share with the
 * request; the best one whose required arguments all fill wins.
 */
export const schemaStage = {
    name: "schema",
    route: (request, tools, options) => {
        const parsers = { ...BUILT_IN_PARSERS, ...options.toolParsers };
        const requestWords = normalizedKeywords(request);
        const scored = tools
            .filter((tool) => !parsers[tool.name])
            .map((tool) => ({
            tool,
            score: shared(requestWords, toolVocabulary(tool)),
        }))
            .filter(({ score }) => score > 0 || options.onlyTool)
            .sort((a, b) => b.score - a.score);
        for (const { tool, score } of scored) {
            const filled = fillFromSchema(request, tool, options.engine);
            if (filled)
                return {
                    toolName: tool.name,
                    method: filled.method,
                    score,
                    ...filled.call,
                };
        }
        return null;
    },
};
export const DEFAULT_ROUTE_STAGES = [
    parserStage,
    exampleStage,
    schemaStage,
];
export function routeToolCall(request, tools, options) {
    const candidates = options.onlyTool
        ? tools.filter((t) => t.name === options.onlyTool)
        : tools;
    for (const stage of options.routeStages ?? DEFAULT_ROUTE_STAGES) {
        const routed = stage.route(request, candidates, options);
        if (routed)
            return routed;
    }
    return null;
}
/** Fill a tool's input from its JSON schema, by type. */
export function fillFromSchema(request, tool, engine, 
/**
 * Where each argument must be found, by name: [start, end) of the request.
 * An argument with a region is searched only there, and free text takes the
 * region itself. Others are searched in the whole request, as before.
 */
regions = new Map()) {
    const schema = tool.inputSchema;
    const properties = Object.entries(schema.properties ?? {});
    const required = new Set(schema.required ?? []);
    const used = [];
    const input = {};
    const args = [];
    let method = "schema";
    const take = (name, start, end, value) => {
        used.push([start, end]);
        input[name] = value;
        args.push({ name, start, end, text: request.slice(start, end) });
    };
    const free = (start, end) => used.every(([s, e]) => end <= s || start >= e);
    let region;
    const inRegion = (start, end) => !region || (start >= region[0] && end <= region[1]);
    const firstFree = (pattern) => {
        for (const m of request.matchAll(pattern)) {
            const start = m.index;
            if (free(start, start + m[0].length) &&
                inRegion(start, start + m[0].length))
                return m;
        }
        return null;
    };
    // Enum values are picked together, so cue words can tell "from" from "to".
    // Properties that share a region are picked together inside it.
    const aliases = toolAliases(tool);
    const enumPicks = pickEnums(request, properties.filter(([name]) => !regions.has(name)), aliases);
    const byRegion = new Map();
    for (const [name, prop] of properties) {
        const r = regions.get(name);
        if (!r)
            continue;
        const key = r.join(":");
        byRegion.set(key, [...(byRegion.get(key) ?? []), [name, prop]]);
    }
    for (const [key, group] of byRegion) {
        const [start, end] = key.split(":").map(Number);
        for (const [name, pick] of pickEnums(request.slice(start, end), group, aliases)) {
            enumPicks.set(name, {
                ...pick,
                start: pick.start + start,
                end: pick.end + start,
            });
        }
    }
    // Typed values first (they are unambiguous), free text last.
    const freeText = [];
    for (const [name, prop] of properties) {
        // A nullable type such as ["string", "null"] is filled as its non-null type.
        const type = Array.isArray(prop.type)
            ? prop.type.find((t) => t !== "null")
            : prop.type;
        // An optional argument is filled only from strong evidence (an enum value);
        // any stray number would otherwise land in, say, an optional limit.
        // An optional argument with a region of its own is filled: the example
        // says where it is.
        if (!required.has(name) && !Array.isArray(prop.enum) && !regions.has(name))
            continue;
        region = regions.get(name);
        if (Array.isArray(prop.enum)) {
            const pick = enumPicks.get(name);
            if (pick)
                take(name, pick.start, pick.end, pick.value);
        }
        else if (type === "number" || type === "integer") {
            // A whole number, not part of one: no "5" from "3.5" and no "-19" from
            // "COVID-19". A sign counts only when no word comes right before it.
            const m = firstFree(type === "integer"
                ? /(?<![\w.]|\w-)(?:(?<!\w)-)?\d+(?!\w|\.\d)/g
                : /(?<![\w.]|\w-)(?:(?<!\w)-)?(?:\d+(?:\.\d+)?|\.\d+)(?!\w|\.\d)/g);
            if (m)
                take(name, m.index, m.index + m[0].length, Number(m[0]));
        }
        else if (type === "boolean") {
            const m = firstFree(/\b(true|false|yes|no)\b/gi);
            if (m)
                take(name, m.index, m.index + m[0].length, /^(true|yes)$/i.test(m[0]));
        }
        else if (type === "array" && isNumberArray(prop)) {
            const m = firstFree(/\[([^\]]*)\]/g);
            // "[]" is an empty list, and a trailing comma adds nothing.
            const numbers = m?.[1]
                .split(",")
                .map((n) => n.trim())
                .filter((n) => n !== "")
                .map(Number);
            if (m && numbers && !numbers.some(Number.isNaN))
                take(name, m.index, m.index + m[0].length, numbers);
        }
        else if (type === "string" && prop.pattern) {
            const re = new RegExp(`^(?:${prop.pattern})$`);
            const span = longestSpan(request, name, (text) => re.test(text), (s, e) => free(s, e) && inRegion(s, e));
            if (span)
                take(name, span.arguments[0].start, span.arguments[0].end, span.arguments[0].text);
        }
        else if (type === "string") {
            freeText.push([name, prop]);
        }
    }
    // Free text: a quoted string, else the longest run of the request that
    // isn't the tool's own vocabulary. syzygy's own searchCorpus takes the
    // longest span the corpus covers instead.
    const vocabulary = toolVocabulary(tool);
    region = undefined;
    for (const [name] of freeText) {
        const own = regions.get(name);
        if (own && tool.name === "searchCorpus") {
            // syzygy's own search still takes only text the corpus covers.
            const covered = coveredSpan(request, engine, (s, e) => free(s, e) && s >= own[0] && e <= own[1]);
            if (covered) {
                method = "coverage";
                take(name, covered[0], covered[1], request.slice(covered[0], covered[1]));
            }
            continue;
        }
        if (own) {
            // The text under the example's blank, trimmed of spaces and end punctuation.
            const text = request.slice(own[0], own[1]);
            const lead = text.length - text.trimStart().length;
            const trimmed = text.trim().replace(/[\s.,!?;:]+$/, "");
            const start = own[0] + lead;
            if (trimmed && free(start, start + trimmed.length))
                take(name, start, start + trimmed.length, trimmed);
            continue;
        }
        if (!required.has(name))
            continue;
        // A single quote opens only after a non-word character, so the
        // apostrophes in "Bob's" and "don't" are not quotes.
        const quoted = firstFree(/"([^"]+)"|(?<!\w)'([^']+)'(?!\w)|`([^`]+)`/g);
        if (quoted) {
            const inner = quoted[1] ?? quoted[2] ?? quoted[3];
            const start = quoted.index + 1;
            take(name, start, start + inner.length, inner);
            continue;
        }
        if (tool.name === "searchCorpus") {
            // syzygy's own search only works on text the corpus covers, so a span
            // it doesn't cover is never a useful argument.
            const covered = coveredSpan(request, engine, free);
            if (covered) {
                method = "coverage";
                take(name, covered[0], covered[1], request.slice(covered[0], covered[1]));
            }
            continue;
        }
        const run = leftoverRun(request, vocabulary, free);
        if (run)
            take(name, run[0], run[1], request.slice(run[0], run[1]));
    }
    for (const name of required)
        if (!(name in input))
            return null;
    return { call: { input, arguments: args }, method };
}
/** Longest token-aligned span of the request that `accept` takes. */
function longestSpan(request, name, accept, free = () => true) {
    const tokens = tokenize(request);
    let best = null;
    for (let i = 0; i < tokens.length; i++) {
        // At most 64 tokens: patterns describe ids and codes, not paragraphs, and
        // the bound keeps a long request from taking cubic time.
        for (let j = Math.min(tokens.length, i + 64) - 1; j >= i; j--) {
            const start = tokens[i].start;
            const end = tokens[j].end;
            if (best && end - start <= best.end - best.start)
                break;
            const text = request.slice(start, end);
            if (free(start, end) && accept(text))
                best = { name, start, end, text };
        }
    }
    return best ? { input: { [name]: best.text }, arguments: [best] } : null;
}
/** Longest span of two or more tokens (the engine's default minMatch) in the corpus. */
function coveredSpan(request, engine, free) {
    const tokens = tokenize(request);
    let best = null;
    for (let i = 0; i < tokens.length; i++) {
        for (let j = i + 1; j < tokens.length; j++) {
            const values = tokens.slice(i, j + 1).map((t) => t.value);
            if (!engine.stores.some((store) => store.count(values) > 0))
                break;
            const span = [tokens[i].start, tokens[j].end];
            // A search prompt needs a real word; "1]" occurs in code but says nothing.
            const hasWord = values.some((v) => /[a-z]/.test(v) && keywords(v).size > 0);
            if (hasWord &&
                free(...span) &&
                (!best || span[1] - span[0] > best[1] - best[0])) {
                best = span;
            }
        }
    }
    return best;
}
/** Longest run of tokens outside the tool's vocabulary, trimmed of stopwords. */
function leftoverRun(request, vocabulary, free) {
    const tokens = tokenize(request);
    const content = (t) => keywords(t.value).size > 0;
    let best = null;
    let i = 0;
    while (i < tokens.length) {
        if (vocabulary.has(normalizeWord(tokens[i].value)) ||
            !free(tokens[i].start, tokens[i].end)) {
            i++;
            continue;
        }
        let j = i;
        while (j + 1 < tokens.length &&
            !vocabulary.has(normalizeWord(tokens[j + 1].value)) &&
            free(tokens[j + 1].start, tokens[j + 1].end)) {
            j++;
        }
        let [a, b] = [i, j];
        while (a <= b && !content(tokens[a]))
            a++;
        while (b >= a && !content(tokens[b]))
            b--;
        if (a <= b) {
            const span = [tokens[a].start, tokens[b].end];
            if (!best || span[1] - span[0] > best[1] - best[0])
                best = span;
        }
        i = j + 1;
    }
    return best;
}
/** Keywords a tool is known by: name parts, description, properties, values. */
export function toolVocabulary(tool) {
    const schema = tool.inputSchema;
    const parts = [splitIdentifier(tool.name), tool.description ?? ""];
    for (const [name, prop] of Object.entries(schema.properties ?? {})) {
        parts.push(splitIdentifier(name), prop.description ?? "");
        if (Array.isArray(prop.enum))
            parts.push(prop.enum.join(" "));
    }
    for (const example of tool.inputExamples ?? []) {
        for (const value of Object.values(example.input))
            if (typeof value === "string")
                parts.push(value);
    }
    for (const [alias, value] of Object.entries(toolAliases(tool)))
        parts.push(alias, value);
    return normalizedKeywords(parts.join(" "));
}
function splitIdentifier(name) {
    return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
}
function isNumberArray(prop) {
    const items = prop.items;
    return !!items && (items.type === "number" || items.type === "integer");
}
function shared(a, b) {
    let n = 0;
    for (const word of a)
        if (b.has(word))
            n++;
    return n;
}
