import { nodeFsPromises } from "./builtins.ts";
import {
  decodeIndex,
  encodeIndex,
  type IndexFile,
  type ShardInfo,
  type StoreIndex,
} from "./index_file.ts";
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

/** How `Store.load` reads an index file. */
export interface LoadOptions {
  /**
   * Memory-map the file instead of reading it into the heap. Token arrays
   * and document text then stay in the OS page cache, shared and
   * reclaimable; document text is decoded only when read. Needs
   * `Bun.mmap`, which Bun does not support on Windows. Do not change or
   * truncate the file while it is mapped. Default false.
   */
  mmap?: boolean;
  /**
   * Check the whole file's CRC-32. Default true for a normal load and false
   * for `mmap`, where reading every byte would undo the point of mapping.
   * Header, length, version and section checks always run.
   */
  verify?: boolean;
}

/**
 * The part of a store that generation reads: `Store` and `ShardedStore`
 * both implement it, so an `Engine` can search either.
 */
export interface SpanSearch {
  readonly name: string;
  readonly documents: SourceDocument[];
  readonly tokenCount: number;
  document(id: string): SourceDocument | undefined;
  count(pattern: string[]): number;
  longestSuffixMatch(context: string[], maxLength: number): number;
  candidates(
    context: string[],
    matchLength: number,
    spanTokens: number,
    maxOccurrences?: number,
  ): CandidateSpan[];
}

/** A span read at one position, before grouping. */
export interface Span {
  values: string[];
  texts: string[];
  quote: string;
  source: SpanSource;
}

const SEPARATOR = 0;
const SENTENCE_END = new Set([".", "!", "?"]);

/**
 * A store is a set of documents indexed by one suffix array over their
 * concatenated token ids. Documents are separated by id 0, which no pattern
 * contains, so a match can never cross a document boundary.
 */
export class Store implements SpanSearch {
  readonly name: string;
  readonly documents: SourceDocument[];
  readonly tokenCount: number;
  /** Set when this store is one shard of a larger corpus. */
  readonly shard?: ShardInfo;

  #ids: Int32Array;
  #suffixArray: Int32Array;
  /** Character offsets of each token in its document. */
  #starts: Int32Array;
  #ends: Int32Array;
  /** Token id -> value, and value -> id. Id 0 is the separator. */
  #values: string[];
  /** Built on first use: a shard searched through `ShardedStore` never needs it. */
  #vocab?: Map<string, number>;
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
  constructor(
    name: string,
    documents: SourceDocument[],
    index?: StoreIndex,
    shard?: ShardInfo,
  ) {
    this.name = name;
    this.documents = documents;
    this.shard = shard;
    for (const doc of documents) this.#byId.set(doc.id, doc);

    const built = index ?? buildIndex(documents);
    this.#values = built.vocab;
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
        shard: this.shard,
      },
      TOKENIZER_VERSION,
    );
  }

  /**
   * A store from `toBytes` output, without re-tokenizing or re-sorting.
   * Throws if the bytes are truncated, corrupt, or from another format or
   * tokenizer version.
   */
  static fromBytes(
    bytes: Uint8Array,
    options: { verify?: boolean; lazyText?: boolean } = {},
  ): Store {
    const file = decodeIndex(bytes, TOKENIZER_VERSION, options);
    return new Store(file.name, file.documents, file.index, file.shard);
  }

  /** Write the index to `path`, to `Store.load` later. */
  async save(path: string): Promise<void> {
    await nodeFsPromises("Store.save").writeFile(path, this.toBytes());
  }

  /** Load an index written by `save`; see `LoadOptions`. */
  static async load(path: string, options: LoadOptions = {}): Promise<Store> {
    const file = await readIndex(path, options);
    return new Store(file.name, file.documents, file.index, file.shard);
  }

  /** Number of distinct token values, plus one for the separator. */
  get vocabSize(): number {
    return this.#values.length;
  }

  /** The token values, indexed by id. Entry 0 is the separator. */
  get vocab(): readonly string[] {
    return this.#values;
  }

  /** Token ids of `pattern`, or null when a value is not in the store. */
  idsOf(pattern: string[]): number[] | null {
    if (!this.#vocab) {
      this.#vocab = new Map();
      for (let id = 1; id < this.#values.length; id++) {
        this.#vocab.set(this.#values[id], id);
      }
    }
    const ids: number[] = [];
    for (const value of pattern) {
      const id = this.#vocab.get(value);
      if (id === undefined) return null;
      ids.push(id);
    }
    return ids;
  }

  /** Token id at a position; 0 is a separator, and past the end reads as one. */
  idAt(position: number): number {
    return position < this.#ids.length ? this.#ids[position] : SEPARATOR;
  }

  /** The position at a rank in the suffix array. */
  suffixAt(rank: number): number {
    return this.#suffixArray[rank];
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
    // Read positions straight out of the suffix-array range. A huge range is
    // evenly sampled (instead of taking a biased prefix) without first
    // copying every occurrence, which is what made common short patterns
    // cost time proportional to corpus size.
    const spans: (Span | null)[] = [];
    for (const rank of sampleRanks(lo, hi, maxOccurrences)) {
      spans.push(this.spanAt(this.#suffixArray[rank], matchLength, spanTokens));
    }
    return groupSpans(spans, matchLength);
  }

  /**
   * The span after an occurrence of a `matchLength`-token pattern at
   * `position`: up to `spanTokens` tokens, stopping after a sentence
   * boundary or at the document end. Null when the pattern ends its
   * document.
   */
  spanAt(
    position: number,
    matchLength: number,
    spanTokens: number,
  ): Span | null {
    const spanStart = position + matchLength;
    const docIndex = this.#docOf[spanStart];
    if (docIndex < 0) return null; // Context ended exactly at a document end.
    const text = this.documents[docIndex].text;

    let end = spanStart;
    while (this.#ids[end] !== SEPARATOR && end - spanStart < spanTokens) {
      const value = this.#values[this.#ids[end]];
      end++;
      if (SENTENCE_END.has(value) && end - spanStart >= 3) break;
    }
    if (end === spanStart) return null;

    const values: string[] = [];
    const texts: string[] = [];
    for (let i = spanStart; i < end; i++) {
      values.push(this.#values[this.#ids[i]]);
      texts.push(text.slice(this.#starts[i], this.#ends[i]));
    }
    return {
      values,
      texts,
      quote: text.slice(this.#starts[spanStart], this.#ends[end - 1]),
      source: {
        store: this.name,
        document: this.documents[docIndex].id,
        start: this.#starts[spanStart],
        end: this.#ends[end - 1],
      },
    };
  }

  /** Suffix-array range [lo, hi) of `pattern`; empty when a token is unknown. */
  #patternRange(pattern: string[]): [number, number] {
    if (pattern.length === 0) return [0, 0];
    const patternIds = this.idsOf(pattern);
    return patternIds ? this.rangeOfIds(patternIds) : [0, 0];
  }

  /** Suffix-array range [lo, hi) of suffixes starting with `patternIds`. */
  rangeOfIds(patternIds: number[]): [number, number] {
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

/**
 * Ranks [lo, hi) of a suffix-array range, evenly sampled down to at most
 * `maxOccurrences`.
 */
export function sampleRanks(
  lo: number,
  hi: number,
  maxOccurrences: number,
): number[] {
  const total = hi - lo;
  if (total <= 0) return [];
  const take = Math.min(total, maxOccurrences);
  const step = total / take;
  const ranks: number[] = [];
  for (let i = 0; i < take; i++) ranks.push(lo + Math.floor(i * step));
  return ranks;
}

/** Group spans by token values, counting repeats; first seen cites. */
export function groupSpans(
  spans: Iterable<Span | null>,
  matchLength: number,
): CandidateSpan[] {
  const grouped = new Map<string, CandidateSpan>();
  for (const span of spans) {
    if (!span) continue;
    const key = span.values.join("\u0001");
    const existing = grouped.get(key);
    if (existing) existing.occurrences++;
    else grouped.set(key, { ...span, matchLength, occurrences: 1 });
  }
  return [...grouped.values()];
}

/** Read and decode an index file; see `LoadOptions`. */
export async function readIndex(
  path: string,
  options: LoadOptions = {},
): Promise<IndexFile> {
  if (!options.mmap) {
    const { readFile } = nodeFsPromises("Loading an index file");
    return decodeIndex(await readFile(path), TOKENIZER_VERSION, {
      verify: options.verify ?? true,
    });
  }
  return decodeIndex(mapFile(path), TOKENIZER_VERSION, {
    verify: options.verify ?? false,
    lazyText: true,
  });
}

/** `Bun.mmap`, read-only in effect, with a clear error where it is missing. */
function mapFile(path: string): Uint8Array {
  if (typeof Bun === "undefined" || typeof Bun.mmap !== "function") {
    throw new Error("memory-mapped loading needs Bun.mmap");
  }
  if (process.platform === "win32") {
    throw new Error(
      "memory-mapped loading is not available on Windows (Bun.mmap does not support it); load without mmap",
    );
  }
  try {
    // A private mapping: a stray write can never reach the file.
    return Bun.mmap(path, { shared: false });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot memory-map ${path}: ${reason}`);
  }
}

/**
 * Tokenize, assign ids, and sort: the work `Store.load` skips. Ids continue
 * from `vocab` (which is not changed), so shards built in turn share ids.
 */
export function buildIndex(
  documents: SourceDocument[],
  baseVocab: readonly string[] = [""],
): StoreIndex {
  const vocab = [...baseVocab];
  const idOf = new Map<string, number>();
  for (let id = 1; id < vocab.length; id++) idOf.set(vocab[id], id);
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
