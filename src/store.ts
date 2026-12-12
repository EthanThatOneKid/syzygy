import { buildSuffixArray } from "./suffix_array.ts";
import { type Token, tokenize } from "./tokenizer.ts";

/** A document in a store. `id` is how provenance refers to it. */
export interface SourceDocument {
  id: string;
  text: string;
}

/** One place a span came from, down to character offsets. */
export interface SpanSource {
  store: string;
  document: string;
  /** Character offset of the span in the source document. */
  start: number;
  /** Character offset one past the end of the span. */
  end: number;
}

/** A candidate continuation found in a store, before scoring. */
export interface CandidateSpan {
  /** Normalized token values of the span. */
  values: string[];
  /** Original token texts of the span. */
  texts: string[];
  /** Exact slice of the source document the span was copied from. */
  quote: string;
  source: SpanSource;
  /** How many context tokens matched to find this span. */
  matchLength: number;
  /** How many times this exact span followed a matching context. */
  occurrences: number;
}

interface IndexedDocument {
  id: string;
  text: string;
  tokens: Token[];
  /** Global token index of this document's first token. */
  offset: number;
}

const SEPARATOR = 0;
const SENTENCE_END = new Set([".", "!", "?"]);

/**
 * A store is a set of documents indexed by one suffix array over their
 * concatenated token ids. Documents are separated by id 0, which no pattern
 * contains, so a match can never cross a document boundary.
 */
export class Store {
  readonly name: string;
  readonly documents: SourceDocument[];
  readonly tokenCount: number;

  #docs: IndexedDocument[] = [];
  #ids: Int32Array;
  #suffixArray: Int32Array;
  #vocab = new Map<string, number>();
  /** Global token index -> document index, or -1 for a separator. */
  #docOf: Int32Array;
  #byId = new Map<string, SourceDocument>();

  /** The document with this id, if the store has it. */
  document(id: string): SourceDocument | undefined {
    return this.#byId.get(id);
  }

  constructor(name: string, documents: SourceDocument[]) {
    this.name = name;
    this.documents = documents;
    for (const doc of documents) this.#byId.set(doc.id, doc);

    const ids: number[] = [];
    const docOf: number[] = [];
    documents.forEach((doc, docIndex) => {
      const tokens = tokenize(doc.text);
      this.#docs.push({
        id: doc.id,
        text: doc.text,
        tokens,
        offset: ids.length,
      });
      for (const token of tokens) {
        let id = this.#vocab.get(token.value);
        if (id === undefined) {
          id = this.#vocab.size + 1;
          this.#vocab.set(token.value, id);
        }
        ids.push(id);
        docOf.push(docIndex);
      }
      ids.push(SEPARATOR);
      docOf.push(-1);
    });

    this.#ids = Int32Array.from(ids);
    this.#docOf = Int32Array.from(docOf);
    this.#suffixArray = buildSuffixArray(this.#ids);
    this.tokenCount = ids.length - documents.length;
  }

  /** Global start positions of every occurrence of `pattern`, or []. */
  occurrences(pattern: string[]): number[] {
    const [lo, hi] = this.#patternRange(pattern);
    return Array.from(this.#suffixArray.subarray(lo, hi));
  }

  /**
   * The document and token index at a global position (as `occurrences`
   * returns), or null at a separator between documents.
   */
  locate(position: number): { document: string; token: number } | null {
    const docIndex = this.#docOf[position];
    if (docIndex === undefined || docIndex < 0) return null;
    const doc = this.#docs[docIndex];
    return { document: doc.id, token: position - doc.offset };
  }

  /** Number of occurrences of `pattern`, without materializing them. */
  count(pattern: string[]): number {
    const [lo, hi] = this.#patternRange(pattern);
    return hi - lo;
  }

  /**
   * Length of the longest suffix of `context` that occurs in this store,
   * capped at `maxLength`. Monotonic — if a suffix of length L occurs, every
   * shorter suffix occurs too — so this binary-searches the length.
   */
  longestSuffixMatch(context: string[], maxLength: number): number {
    let lo = 0;
    let hi = Math.min(context.length, maxLength);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const suffix = context.slice(context.length - mid);
      if (this.count(suffix) > 0) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /**
   * Candidate continuations after the last `matchLength` tokens of
   * `context`. Each occurrence contributes the span that followed it, up to
   * `spanTokens` tokens and stopping after a sentence boundary. Identical
   * spans are grouped and counted.
   */
  candidates(
    context: string[],
    matchLength: number,
    spanTokens: number,
    maxOccurrences = 400,
  ): CandidateSpan[] {
    if (matchLength <= 0) return [];
    const pattern = context.slice(context.length - matchLength);
    const [lo, hi] = this.#patternRange(pattern);
    const total = hi - lo;
    if (total === 0) return [];
    // Read positions straight out of the suffix-array range. A huge range is
    // evenly sampled (instead of taking a biased prefix) without first
    // copying every occurrence, which is what made common short patterns
    // cost time proportional to corpus size.
    const take = Math.min(total, maxOccurrences);
    const step = total / take;
    const positions: number[] = [];
    for (let i = 0; i < take; i++) {
      positions.push(this.#suffixArray[lo + Math.floor(i * step)]);
    }

    const grouped = new Map<string, CandidateSpan>();
    for (const position of positions) {
      const spanStart = position + matchLength;
      const docIndex = this.#docOf[spanStart];
      if (docIndex < 0) continue; // Context ended exactly at a document end.
      const doc = this.#docs[docIndex];
      const firstToken = spanStart - doc.offset;
      if (firstToken >= doc.tokens.length) continue;

      let lastToken = firstToken;
      while (
        lastToken < doc.tokens.length &&
        lastToken - firstToken < spanTokens
      ) {
        const token = doc.tokens[lastToken];
        lastToken++;
        if (SENTENCE_END.has(token.value) && lastToken - firstToken >= 3) break;
      }
      const span = doc.tokens.slice(firstToken, lastToken);
      if (span.length === 0) continue;

      const values = span.map((t) => t.value);
      const key = values.join("");
      const existing = grouped.get(key);
      if (existing) {
        existing.occurrences++;
        continue;
      }
      grouped.set(key, {
        values,
        texts: span.map((t) => t.text),
        quote: doc.text.slice(span[0].start, span[span.length - 1].end),
        source: {
          store: this.name,
          document: doc.id,
          start: span[0].start,
          end: span[span.length - 1].end,
        },
        matchLength,
        occurrences: 1,
      });
    }
    return [...grouped.values()];
  }

  /** Suffix-array range [lo, hi) of `pattern`; empty when a token is unknown. */
  #patternRange(pattern: string[]): [number, number] {
    if (pattern.length === 0) return [0, 0];
    const patternIds: number[] = [];
    for (const value of pattern) {
      const id = this.#vocab.get(value);
      if (id === undefined) return [0, 0];
      patternIds.push(id);
    }
    return this.#range(patternIds);
  }

  /** Suffix-array range [lo, hi) of suffixes starting with `patternIds`. */
  #range(patternIds: number[]): [number, number] {
    const compare = (position: number): number => {
      for (let i = 0; i < patternIds.length; i++) {
        const id =
          position + i < this.#ids.length ? this.#ids[position + i] : SEPARATOR;
        if (id !== patternIds[i]) return id < patternIds[i] ? -1 : 1;
      }
      return 0;
    };
    let lo = 0;
    let hi = this.#suffixArray.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(this.#suffixArray[mid]) < 0) lo = mid + 1;
      else hi = mid;
    }
    const start = lo;
    hi = this.#suffixArray.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(this.#suffixArray[mid]) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return [start, lo];
  }
}
