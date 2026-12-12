/**
 * A small, general rewrite engine for reading tool arguments out of a request.
 *
 * - `lex` splits a request into pieces. Every piece keeps the [start, end)
 *   characters of the request it came from.
 * - A `Rule` replaces a run of pieces with one canonical piece ("two thirds"
 *   becomes "2/3"). The new piece spans all the pieces it replaced, so
 *   positions always lead back to the original words.
 * - A `RuleSet` groups rules by purpose (number words, operator words, ...).
 *   Rule sets run in order, so a later set sees what earlier sets produced.
 * - A `Reader` is a purpose: rule sets, an `accept` check on canonical text,
 *   and an optional `guard` that rejects a span its neighbors show is partial.
 *   `read` returns the longest accepted span.
 *
 * Adding a purpose (dates, money, ...) means writing rule sets and a reader,
 * then passing `readerParser(...)` as a tool parser. The router is unchanged.
 */
import type { ParsedCall, ToolParser } from "./router.ts";

export type Piece = { text: string; start: number; end: number };

/** What a rule does at a position: replace `length` pieces with `text`. */
export type Rewrite = { length: number; text: string };

export type Rule = {
  name: string;
  apply: (pieces: Piece[], i: number) => Rewrite | null;
};

export type RuleSet = { purpose: string; rules: Rule[] };

export type Reader<T = string> = {
  purpose: string;
  ruleSets: RuleSet[];
  /** The value for a canonical text, or null when it isn't one. */
  accept: (text: string) => T | null;
  /** False when the span [i, j] of `pieces` is only part of what was meant. */
  guard?: (pieces: Piece[], i: number, j: number) => boolean;
  /** Which pieces a span may start and end at. Prunes the search. */
  edge?: (piece: Piece, side: "start" | "end") => boolean;
  /** The longest span tried, in pieces (default 64): keeps long requests fast. */
  maxPieces?: number;
};

export type Reading<T> = {
  value: T;
  canonical: string;
  start: number;
  end: number;
  text: string;
};

/**
 * A number may carry a sign when no word or closing bracket comes right before
 * it ("-> -3", but not "COVID-19" or "5-3"), thousands separators ("1,000")
 * and a leading decimal point (".5").
 */
const NUMBER = String.raw`(?:(?<![\w)\]])-)?(?:\d{1,3}(?:,\d{3})+(?![\d.])|\d+(?:\.\d+)?|\.\d+)(?:\/\d+)?`;
const LEXEME = new RegExp(
  String.raw`\[(?:[^\[\]]|\[[^\[\]]*\])*\]|${NUMBER}|[A-Za-z]+(?:[-'][A-Za-z]+)*|->|=>|\S`,
  "g",
);

export function lex(request: string): Piece[] {
  return [...request.matchAll(LEXEME)].map((m) => ({
    text: canonicalLexeme(m[0]),
    start: m.index!,
    end: m.index! + m[0].length,
  }));
}

function canonicalLexeme(text: string): string {
  // A list is written one way, whatever its spacing: "[1, 2]" -> "[1,2]".
  if (text.startsWith("[")) return text.replace(/\s+/g, "");
  // "1,000" -> "1000", ".5" -> "0.5".
  if (/^-?[\d.]/.test(text))
    return text.replace(/,/g, "").replace(/^(-?)\./, "$10.");
  return text;
}

/** Apply rule sets in order. Each set runs left to right until nothing changes. */
export function rewrite(pieces: Piece[], ruleSets: RuleSet[]): Piece[] {
  let out = pieces;
  for (const set of ruleSets) {
    const next: Piece[] = [...out];
    // Rules that make progress never reach this bound; it only stops a rule
    // that keeps rewriting the same piece.
    const limit = 16 * (next.length + 1);
    for (let i = 0, steps = 0; i < next.length && steps < limit; steps++) {
      let changed = false;
      for (const rule of set.rules) {
        const r = rule.apply(next, i);
        if (!r || r.length < 1) continue;
        const replaced = next.slice(i, i + r.length);
        next.splice(i, r.length, {
          text: r.text,
          start: replaced[0].start,
          end: replaced.at(-1)!.end,
        });
        changed = true;
        break;
      }
      // After a rewrite, look again at the same position: the new piece may
      // start a longer pattern ("1" + "half" after "one" became "1").
      if (!changed) i++;
    }
    out = next;
  }
  return out;
}

export function render(pieces: Piece[], i = 0, j = pieces.length - 1): string {
  return pieces
    .slice(i, j + 1)
    .map((p) => p.text)
    .join(" ");
}

/** The longest span of the request that the reader accepts, after rewriting. */
export function read<T>(request: string, reader: Reader<T>): Reading<T> | null {
  const pieces = rewrite(lex(request), reader.ruleSets);
  const maxPieces = reader.maxPieces ?? 64;
  const edge = reader.edge ?? (() => true);
  let best: Reading<T> | null = null;
  for (let i = 0; i < pieces.length; i++) {
    if (!edge(pieces[i], "start")) continue;
    for (let j = Math.min(pieces.length, i + maxPieces) - 1; j >= i; j--) {
      const start = pieces[i].start;
      const end = pieces[j].end;
      if (best && end - start <= best.end - best.start) break;
      if (!edge(pieces[j], "end")) continue;
      const canonical = render(pieces, i, j);
      const value = reader.accept(canonical);
      if (value === null) continue;
      if (reader.guard && !reader.guard(pieces, i, j)) continue;
      best = { value, canonical, start, end, text: request.slice(start, end) };
    }
  }
  return best;
}

/** A tool parser that fills one argument with a reader's canonical text. */
export function readerParser(
  argument: string,
  reader: Reader<unknown>,
): ToolParser {
  return (request: string): ParsedCall | null => {
    const r = read(request, reader);
    if (!r) return null;
    return {
      input: { [argument]: r.canonical },
      arguments: [{ name: argument, start: r.start, end: r.end, text: r.text }],
    };
  };
}

// Building blocks for rules.

export const word = (p: Piece | undefined): string =>
  p?.text.toLowerCase() ?? "";

/** A fixed phrase, matched case-insensitively, rewritten to `text`. */
export function phrase(words: string, text: string): Rule {
  const parts = words.toLowerCase().split(" ");
  return {
    name: words,
    apply: (pieces, i) =>
      parts.every((w, k) => word(pieces[i + k]) === w)
        ? { length: parts.length, text }
        : null,
  };
}

/**
 * A pattern of slots. A string slot is a literal word; a function slot
 * captures a piece when it returns true. `build` gets the captured texts.
 */
export function pattern(
  name: string,
  slots: (string | ((p: Piece) => boolean))[],
  build: (captured: string[]) => string | null,
): Rule {
  return {
    name,
    apply: (pieces, i) => {
      const captured: string[] = [];
      for (let k = 0; k < slots.length; k++) {
        const slot = slots[k];
        const p = pieces[i + k];
        if (!p) return null;
        if (typeof slot === "string") {
          if (word(p) !== slot) return null;
        } else if (slot(p)) captured.push(p.text);
        else return null;
      }
      const text = build(captured);
      return text === null ? null : { length: slots.length, text };
    },
  };
}
