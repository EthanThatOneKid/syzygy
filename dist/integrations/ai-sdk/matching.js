import { keywords, tokenize } from "../../mod.js";
export function normalizeWord(word) {
    let w = word.toLowerCase();
    // Singular. Short words ("is", "gas", "lbs") are left alone.
    if (w.length > 4 && w.endsWith("ies"))
        w = w.slice(0, -3) + "y";
    else if (w.length > 4 && /(ss|x|z|ch|sh)es$/.test(w))
        w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w))
        w = w.slice(0, -1);
    // UK to US. Length limits keep "more", "four" and "rise" unchanged.
    if (w.length > 4 && /[^aeiou]re$/.test(w))
        w = w.slice(0, -2) + "er";
    else if (w.length > 5 && w.endsWith("ise"))
        w = w.slice(0, -3) + "ize";
    else if (w.length > 5 && w.endsWith("our"))
        w = w.slice(0, -3) + "or";
    return w;
}
/** Content words of a text, normalized. */
export function normalizedKeywords(text) {
    return new Set([...keywords(text)].map(normalizeWord));
}
/** A tool's declared aliases: request word -> enum value. */
export function toolAliases(tool) {
    const aliases = tool.providerOptions?.syzygy?.aliases;
    if (!aliases || typeof aliases !== "object")
        return {};
    return Object.fromEntries(Object.entries(aliases).filter((entry) => typeof entry[1] === "string"));
}
const TARGET_CUES = new Set(["to", "into", "in", "as"]);
const TARGET_ROLE = new Set(["to", "target", "destination", "into", "output"]);
const SOURCE_ROLE = new Set(["from", "source", "origin", "input"]);
/**
 * Pick a value for every enum property from the request. Properties with the
 * same set of enum values are assigned together, using cue words.
 */
export function pickEnums(request, properties, aliases) {
    const tokens = tokenize(request);
    const groups = new Map();
    for (const [name, prop] of properties) {
        if (!Array.isArray(prop.enum))
            continue;
        const values = prop.enum.filter((v) => typeof v === "string" || typeof v === "number");
        const key = JSON.stringify(values.map(String).sort());
        const group = groups.get(key) ?? { names: [], values, roles: [] };
        group.names.push(name);
        group.roles.push(roleOf(name, prop));
        groups.set(key, group);
    }
    const picks = new Map();
    for (const { names, values, roles } of groups.values()) {
        const found = occurrences(tokens, values, aliases);
        if (names.length === 1) {
            if (found[0])
                picks.set(names[0], found[0]);
            continue;
        }
        const open = names.map((name, i) => ({ name, role: roles[i] }));
        const left = [...found];
        // First, values with a cue go to the property with the matching role.
        for (const occ of found) {
            const cue = cueOf(tokens, occ.index);
            const slot = cue ? open.find((p) => p.role === cue) : undefined;
            if (!slot)
                continue;
            picks.set(slot.name, occ);
            open.splice(open.indexOf(slot), 1);
            left.splice(left.indexOf(occ), 1);
        }
        // Then the rest, in order.
        for (const slot of open) {
            const occ = left.shift();
            if (occ)
                picks.set(slot.name, occ);
        }
    }
    return picks;
}
function roleOf(name, prop) {
    const words = tokenize(`${name.replace(/([a-z0-9])([A-Z])/g, "$1 $2")} ${prop.description ?? ""}`).map((t) => t.value);
    if (words.some((w) => TARGET_ROLE.has(w)))
        return "target";
    if (words.some((w) => SOURCE_ROLE.has(w)))
        return "source";
    return null;
}
function cueOf(tokens, index) {
    const previous = tokens[index - 1]?.value;
    if (previous === undefined)
        return null;
    if (TARGET_CUES.has(previous))
        return "target";
    if (previous === "from" || /^\d+$/.test(previous))
        return "source";
    return null;
}
/** Non-overlapping matches of enum values and their aliases, in request order. */
function occurrences(tokens, values, aliases) {
    const phrases = values.map((value) => ({
        words: tokenize(String(value)).map((t) => normalizeWord(t.value)),
        value,
    }));
    for (const [alias, target] of Object.entries(aliases)) {
        const value = values.find((v) => String(v).toLowerCase() === target.toLowerCase());
        if (value !== undefined)
            phrases.push({
                words: tokenize(alias).map((t) => normalizeWord(t.value)),
                value,
            });
    }
    phrases.sort((a, b) => b.words.length - a.words.length);
    const normalized = tokens.map((t) => normalizeWord(t.value));
    const found = [];
    for (let i = 0; i < tokens.length; i++) {
        for (const { words, value } of phrases) {
            const n = words.length;
            if (n === 0 || i + n > tokens.length)
                continue;
            if (!words.every((w, k) => normalized[i + k] === w))
                continue;
            found.push({
                start: tokens[i].start,
                end: tokens[i + n - 1].end,
                value,
                index: i,
            });
            i += n - 1;
            break;
        }
    }
    return found;
}
