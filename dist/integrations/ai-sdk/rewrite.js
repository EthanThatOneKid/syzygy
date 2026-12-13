/**
 * A number may carry a sign when no word or closing bracket comes right before
 * it ("-> -3", but not "COVID-19" or "5-3"), thousands separators ("1,000")
 * and a leading decimal point (".5").
 */
const NUMBER = String.raw `(?:(?<![\w)\]])-)?(?:\d{1,3}(?:,\d{3})+(?![\d.])|\d+(?:\.\d+)?|\.\d+)(?:\/\d+)?`;
const LEXEME = new RegExp(String.raw `\[(?:[^\[\]]|\[[^\[\]]*\])*\]|${NUMBER}|[A-Za-z]+(?:[-'][A-Za-z]+)*|->|=>|\S`, "g");
export function lex(request) {
    return [...request.matchAll(LEXEME)].map((m) => ({
        text: canonicalLexeme(m[0]),
        start: m.index,
        end: m.index + m[0].length,
    }));
}
function canonicalLexeme(text) {
    // A list is written one way, whatever its spacing: "[1, 2]" -> "[1,2]".
    if (text.startsWith("["))
        return text.replace(/\s+/g, "");
    // "1,000" -> "1000", ".5" -> "0.5".
    if (/^-?[\d.]/.test(text))
        return text.replace(/,/g, "").replace(/^(-?)\./, "$10.");
    return text;
}
/** Apply rule sets in order. Each set runs left to right until nothing changes. */
export function rewrite(pieces, ruleSets) {
    let out = pieces;
    for (const set of ruleSets) {
        const next = [...out];
        // Rules that make progress never reach this bound; it only stops a rule
        // that keeps rewriting the same piece.
        const limit = 16 * (next.length + 1);
        for (let i = 0, steps = 0; i < next.length && steps < limit; steps++) {
            let changed = false;
            for (const rule of set.rules) {
                const r = rule.apply(next, i);
                if (!r || r.length < 1)
                    continue;
                const replaced = next.slice(i, i + r.length);
                next.splice(i, r.length, {
                    text: r.text,
                    start: replaced[0].start,
                    end: replaced.at(-1).end,
                });
                changed = true;
                break;
            }
            // After a rewrite, look again at the same position: the new piece may
            // start a longer pattern ("1" + "half" after "one" became "1").
            if (!changed)
                i++;
        }
        out = next;
    }
    return out;
}
export function render(pieces, i = 0, j = pieces.length - 1) {
    return pieces
        .slice(i, j + 1)
        .map((p) => p.text)
        .join(" ");
}
/** The longest span of the request that the reader accepts, after rewriting. */
export function read(request, reader) {
    const pieces = rewrite(lex(request), reader.ruleSets);
    const maxPieces = reader.maxPieces ?? 64;
    const edge = reader.edge ?? (() => true);
    let best = null;
    for (let i = 0; i < pieces.length; i++) {
        if (!edge(pieces[i], "start"))
            continue;
        for (let j = Math.min(pieces.length, i + maxPieces) - 1; j >= i; j--) {
            const start = pieces[i].start;
            const end = pieces[j].end;
            if (best && end - start <= best.end - best.start)
                break;
            if (!edge(pieces[j], "end"))
                continue;
            const canonical = render(pieces, i, j);
            const value = reader.accept(canonical);
            if (value === null)
                continue;
            if (reader.guard && !reader.guard(pieces, i, j))
                continue;
            best = { value, canonical, start, end, text: request.slice(start, end) };
        }
    }
    return best;
}
/** A tool parser that fills one argument with a reader's canonical text. */
export function readerParser(argument, reader) {
    return (request) => {
        const r = read(request, reader);
        if (!r)
            return null;
        return {
            input: { [argument]: r.canonical },
            arguments: [{ name: argument, start: r.start, end: r.end, text: r.text }],
        };
    };
}
// Building blocks for rules.
export const word = (p) => p?.text.toLowerCase() ?? "";
/** A fixed phrase, matched case-insensitively, rewritten to `text`. */
export function phrase(words, text) {
    const parts = words.toLowerCase().split(" ");
    return {
        name: words,
        apply: (pieces, i) => parts.every((w, k) => word(pieces[i + k]) === w)
            ? { length: parts.length, text }
            : null,
    };
}
/**
 * A pattern of slots. A string slot is a literal word; a function slot
 * captures a piece when it returns true. `build` gets the captured texts.
 */
export function pattern(name, slots, build) {
    return {
        name,
        apply: (pieces, i) => {
            const captured = [];
            for (let k = 0; k < slots.length; k++) {
                const slot = slots[k];
                const p = pieces[i + k];
                if (!p)
                    return null;
                if (typeof slot === "string") {
                    if (word(p) !== slot)
                        return null;
                }
                else if (slot(p))
                    captured.push(p.text);
                else
                    return null;
            }
            const text = build(captured);
            return text === null ? null : { length: slots.length, text };
        },
    };
}
