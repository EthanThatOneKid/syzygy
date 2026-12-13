/**
 * Tokenization for Syzygy.
 *
 * Tokens are words (with an optional trailing contraction) or single
 * punctuation characters. Every token keeps its character offsets in the
 * source document so an emitted span can always be traced back to the exact
 * slice of text it came from.
 */
export interface Token {
  /** Normalized form used for matching: lowercased. */
  value: string;
  /** Original text as it appeared in the document. */
  text: string;
  /** Character offset of the first character in the source document. */
  start: number;
  /** Character offset one past the last character in the source document. */
  end: number;
}

/**
 * Bump whenever tokenization changes (pattern, normalization, offsets), so a
 * saved index built by the old tokenizer is rejected instead of giving
 * wrong matches or offsets.
 */
export const TOKENIZER_VERSION = 1;

const TOKEN_PATTERN = /[A-Za-z0-9_]+(?:'[A-Za-z]+)?|[^\sA-Za-z0-9_]/g;

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    tokens.push({
      value: raw.toLowerCase(),
      text: raw,
      start,
      end: start + raw.length,
    });
  }
  return tokens;
}

/**
 * A fresh global copy of the token pattern. Set `lastIndex` to a token's
 * start and `exec` reads the same tokens `tokenize` finds from there on:
 * the pattern has no lookbehind, so where a scan starts does not change
 * what matches at a token's start.
 */
export function tokenPattern(): RegExp {
  return new RegExp(TOKEN_PATTERN.source, "g");
}

export function tokenValues(text: string): string[] {
  return tokenize(text).map((token) => token.value);
}

const NO_SPACE_BEFORE = new Set([
  ".",
  ",",
  "!",
  "?",
  ";",
  ":",
  "%",
  ")",
  "]",
  "}",
  "'",
  "n't",
  "'s",
  "'re",
  "'ve",
  "'ll",
  "'d",
  "'m",
]);
const NO_SPACE_AFTER = new Set(["(", "[", "{", "$", "#", "@"]);

/** Join token texts back into readable prose. */
export function detokenize(texts: string[]): string {
  let out = "";
  let previous = "";
  for (const text of texts) {
    if (out === "") {
      out = text;
    } else if (
      NO_SPACE_BEFORE.has(text.toLowerCase()) ||
      NO_SPACE_AFTER.has(previous)
    ) {
      out += text;
    } else {
      out += " " + text;
    }
    previous = text;
  }
  return out;
}

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
  "you",
  "your",
]);

/** Content words of a text, used by the relevance head. */
export function keywords(text: string): Set<string> {
  const words = new Set<string>();
  for (const value of tokenValues(text)) {
    if (/^[a-z0-9_]+$/.test(value) && !STOPWORDS.has(value)) {
      words.add(value);
    }
  }
  return words;
}
