import { readFile, writeFile } from "node:fs/promises";
import { decodeIndex, encodeIndex, type StoreIndex } from "./index_file.ts";
import { buildSuffixArray } from "./suffix_array.ts";
import { TOKENIZER_VERSION, tokenize } from "./tokenizer.ts";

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

  #ids: Int32Array;
  #suffixArray: Int32Array;
  /** Character offsets of each token in its document. */
  #starts: Int32Array;
  #ends: Int32Array;
  /** Token id -> value, and value -> id. Id 0 is the separator. */
  #values: string[];
  #vocab = new Map<string, number>();
  /** Global token index -> document index, or -1 for a separator. */
  #docOf: Int32Array;
  /** Document index -> global token index of its first token. */
  #docOffsets: Int32Array;
  #byId = new Map<string, SourceDocument>();

  /** The document with this id, if the store has it. */
  document(id: string): SourceDocument | undefined {
    return this.#byId.get(id);
  }

  /**
   * Index `documents`. `index` is for `Store.load` and `Store.fromBytes`:
   * arrays already built from exactly these documents.
   */
  constructor(name: string, documents: SourceDocument[], index?: StoreIndex) {
    this.name = name;
    this.documents = documents;
    for (const doc of documents) this.#byId.set(doc.id, doc);

    const built = index ?? buildIndex(documents);
    this.#values = built.vocab;
    this.#values.forEach((value, id) => {
      if (id > 0) this.#vocab.set(value, id);
    });
    this.#ids = built.ids;
    this.#suffixArray = built.suffixArray;
    this.#starts = built.starts;
    this.#ends = built.ends;
    this.#docOf = built.docOf;
    this.#docOffsets = built.docOffsets;
    this.tokenCount = this.#ids.length - documents.length;
  }

  /** The store as index-file bytes; see `src/index_file.ts`. */
  toBytes(): Uint8Array {
    return encodeIndex(
      {
        name: this.name,
        documents: this.documents,
        index: {
          vocab: this.#values,
          ids: this.#ids,
          suffixArray: this.#suffixArray,
          starts: this.#starts,
          ends: this.#ends,
          docOf: this.#docOf,
          docOffsets: this.#docOffsets,
        },
      },
      TOKENIZER_VERSION,
    );
  }

  /**
   * A store from `toBytes` output, without re-tokenizing or re-sorting.
   * Throws if the bytes are truncated, corrupt, or from another format or
   * tokenizer version.
   */
  static fromBytes(bytes: Uint8Array): Store {
    const file = decodeIndex(bytes, TOKENIZER_VERSION);
    return new Store(file.name, file.documents, file.index);
  }

  /** Write the index to `path`, to `Store.load` later. */
  async save(path: string): Promise<void> {
    await writeFile(path, this.toBytes());
  }

  /** Load an index written by `save`. */
  static async load(path: string): Promise<Store> {
    return Store.fromBytes(await readFile(path));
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
    return {
      document: this.documents[docIndex].id,
      token: position - this.#docOffsets[docIndex],
    };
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
      const text = this.documents[docIndex].text;

      let end = spanStart;
      while (this.#ids[end] !== SEPARATOR && end - spanStart < spanTokens) {
        const value = this.#values[this.#ids[end]];
        end++;
        if (SENTENCE_END.has(value) && end - spanStart >= 3) break;
      }
      if (end === spanStart) continue;

      const values: string[] = [];
      const texts: string[] = [];
      for (let i = spanStart; i < end; i++) {
        values.push(this.#values[this.#ids[i]]);
        texts.push(text.slice(this.#starts[i], this.#ends[i]));
      }
      const key = values.join("");
      const existing = grouped.get(key);
      if (existing) {
        existing.occurrences++;
        continue;
      }
      grouped.set(key, {
        values,
        texts,
        quote: text.slice(this.#starts[spanStart], this.#ends[end - 1]),
        source: {
          store: this.name,
          document: this.documents[docIndex].id,
          start: this.#starts[spanStart],
          end: this.#ends[end - 1],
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

/** Tokenize, assign ids, and sort: the work `Store.load` skips. */
function buildIndex(documents: SourceDocument[]): StoreIndex {
  const vocab = [""];
  const idOf = new Map<string, number>();
  const ids: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const docOf: number[] = [];
  const docOffsets = new Int32Array(documents.length);
  documents.forEach((doc, docIndex) => {
    docOffsets[docIndex] = ids.length;
    for (const token of tokenize(doc.text)) {
      let id = idOf.get(token.value);
      if (id === undefined) {
        id = vocab.length;
        vocab.push(token.value);
        idOf.set(token.value, id);
      }
      ids.push(id);
      starts.push(token.start);
      ends.push(token.end);
      docOf.push(docIndex);
    }
    ids.push(SEPARATOR);
    starts.push(0);
    ends.push(0);
    docOf.push(-1);
  });
  const idArray = Int32Array.from(ids);
  return {
    vocab,
    ids: idArray,
    suffixArray: buildSuffixArray(idArray),
    starts: Int32Array.from(starts),
    ends: Int32Array.from(ends),
    docOf: Int32Array.from(docOf),
    docOffsets,
  };
}
