import { nodeFsPromises } from "./builtins.ts";
import { FM_SAMPLE_RATE, FMIndex } from "./fm_index.ts";
import {
  decodeIndex,
  encodeIndex,
  type IndexFile,
  type ShardInfo,
  type StoreIndex,
  type SuffixArrayIndex,
} from "./index_file.ts";
import { buildSuffixArray } from "./suffix_array.ts";
import { TOKENIZER_VERSION, tokenize, tokenPattern } from "./tokenizer.ts";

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

/** How a store finds a pattern's occurrences; see `StoreOptions`. */
export type Backend = "suffix-array" | "fm-index";

/** How `Store.build` and `buildShards` index documents. */
export interface StoreOptions {
  /**
   * `"suffix-array"` (default) keeps token ids, a suffix array and each
   * token's offsets: 20 bytes per token, fastest to search. `"fm-index"`
   * (experimental)
   * keeps a compressed index and re-reads tokens from the document text:
   * a much smaller index, slower to generate from. Both give identical
   * results.
   */
  backend?: Backend;
  /**
   * FM-index only: sample every this-many-th suffix-array entry and token
   * offset. Lower is faster and larger. Default 16.
   */
  sampleRate?: number;
}

/** Tokens read forward from a position, before the span is cut. */
interface Read {
  values: string[];
  starts: number[];
  ends: number[];
}

/** What a store needs from its index; one class per backend. */
interface Positions {
  readonly backend: Backend;
  /** Tokens plus one separator per document. */
  readonly length: number;
  rangeOfIds(patternIds: number[]): [number, number];
  suffixAt(rank: number): number;
  /** Document index at a position, or -1 at a separator. */
  docAt(position: number): number;
  /**
   * Up to `max` tokens from `position` in document `docIndex`, stopping at
   * the document end, or after a sentence end once 3 tokens are read.
   */
  read(position: number, docIndex: number, max: number): Read;
  /** Token ids from `position` to the end of its document. */
  idsFrom(position: number): Iterator<number>;
  /** What `toBytes` writes. */
  index(vocab: string[], docOffsets: Int32Array): StoreIndex;
}

/** Token ids, suffix array and offsets as flat arrays. */
class SuffixArrayPositions implements Positions {
  readonly backend = "suffix-array";
  readonly length: number;
  #index: SuffixArrayIndex;
  #ids: Int32Array;
  #suffixArray: Int32Array;
  #starts: Int32Array;
  #ends: Int32Array;
  #docOf: Int32Array;
  #values: string[];

  constructor(index: SuffixArrayIndex) {
    this.#index = index;
    this.#ids = index.ids;
    this.#suffixArray = index.suffixArray;
    this.#starts = index.starts;
    this.#ends = index.ends;
    this.#docOf = index.docOf;
    this.#values = index.vocab;
    this.length = index.ids.length;
  }

  index(vocab: string[]): StoreIndex {
    return { ...this.#index, vocab };
  }

  suffixAt(rank: number): number {
    return this.#suffixArray[rank];
  }

  docAt(position: number): number {
    return this.#docOf[position];
  }

  read(position: number, _docIndex: number, max: number): Read {
    const out: Read = { values: [], starts: [], ends: [] };
    for (
      let i = position;
      this.#ids[i] !== SEPARATOR && i - position < max;
      i++
    ) {
      const value = this.#values[this.#ids[i]];
      out.values.push(value);
      out.starts.push(this.#starts[i]);
      out.ends.push(this.#ends[i]);
      if (SENTENCE_END.has(value) && out.values.length >= 3) break;
    }
    return out;
  }

  *idsFrom(position: number): Iterator<number> {
    for (let i = position; i < this.length && this.#ids[i] !== SEPARATOR; i++) {
      yield this.#ids[i];
    }
  }

  rangeOfIds(patternIds: number[]): [number, number] {
    const ids = this.#ids;
    const compare = (position: number): number => {
      for (let i = 0; i < patternIds.length; i++) {
        const id = position + i < ids.length ? ids[position + i] : SEPARATOR;
        if (id !== patternIds[i]) return id < patternIds[i] ? -1 : 1;
      }
      return 0;
    };
    const sa = this.#suffixArray;
    let lo = 0;
    let hi = sa.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(sa[mid]) < 0) lo = mid + 1;
      else hi = mid;
    }
    const start = lo;
    hi = sa.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(sa[mid]) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return [start, lo];
  }
}

/** Shared by every FM cursor; each sets `lastIndex` before reading. */
const TOKEN_SCANNER = tokenPattern();

/**
 * An FM-index for search, and the document text for reading forward: a
 * token's value and offsets come from re-tokenizing its document from the
 * nearest sampled token offset.
 */
class FMPositions implements Positions {
  readonly backend = "fm-index";
  readonly length: number;
  #fm: FMIndex;
  #docOffsets: Int32Array;
  #documents: SourceDocument[];
  #textSamples: Int32Array;
  #textSampleRate: number;
  #idOf: (value: string) => number;

  constructor(
    fm: FMIndex,
    docOffsets: Int32Array,
    documents: SourceDocument[],
    idOf: (value: string) => number,
  ) {
    this.#fm = fm;
    this.#docOffsets = docOffsets;
    this.#documents = documents;
    this.#textSamples = fm.data.textSamples;
    this.#textSampleRate = fm.data.textSampleRate;
    this.#idOf = idOf;
    this.length = fm.length;
  }

  index(vocab: string[], docOffsets: Int32Array): StoreIndex {
    return { backend: "fm-index", vocab, docOffsets, fm: this.#fm.data };
  }

  rangeOfIds(patternIds: number[]): [number, number] {
    return this.#fm.range(patternIds);
  }

  longestSuffix(ids: number[], maxLength: number): number {
    return this.#fm.longestSuffix(ids, maxLength);
  }

  suffixAt(rank: number): number {
    return this.#fm.suffixAt(rank);
  }

  docAt(position: number): number {
    const offsets = this.#docOffsets;
    if (!(position >= 0 && position < this.length)) return -1;
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= position) lo = mid;
      else hi = mid - 1;
    }
    return position === this.#docEnd(lo) ? -1 : lo;
  }

  /** Position of document `docIndex`'s separator. */
  #docEnd(docIndex: number): number {
    return (
      (docIndex + 1 < this.#docOffsets.length
        ? this.#docOffsets[docIndex + 1]
        : this.length) - 1
    );
  }

  /**
   * A scanner whose next match is the token at `position`, and how many
   * tokens its document has from there.
   */
  #seek(
    position: number,
    docIndex: number,
  ): { text: string; at: number; left: number } {
    const first = this.#docOffsets[docIndex];
    const text = this.#documents[docIndex].text;
    const rate = this.#textSampleRate;
    const sample = Math.floor(position / rate) * rate;
    let from = position;
    TOKEN_SCANNER.lastIndex = 0;
    if (sample >= first) {
      TOKEN_SCANNER.lastIndex = this.#textSamples[sample / rate];
      from = sample;
    } else {
      from = first;
    }
    for (; from < position; from++) TOKEN_SCANNER.exec(text);
    return {
      text,
      at: TOKEN_SCANNER.lastIndex,
      left: this.#docEnd(docIndex) - position,
    };
  }

  read(position: number, docIndex: number, max: number): Read {
    const out: Read = { values: [], starts: [], ends: [] };
    const { text, at, left } = this.#seek(position, docIndex);
    TOKEN_SCANNER.lastIndex = at;
    for (let i = 0; i < left && i < max; i++) {
      const match = TOKEN_SCANNER.exec(text);
      if (!match) break;
      const value = match[0].toLowerCase();
      out.values.push(value);
      out.starts.push(match.index);
      out.ends.push(match.index + match[0].length);
      if (SENTENCE_END.has(value) && out.values.length >= 3) break;
    }
    return out;
  }

  *idsFrom(position: number): Iterator<number> {
    const docIndex = this.docAt(position);
    if (docIndex < 0) return;
    let { text, at, left } = this.#seek(position, docIndex);
    for (; left > 0; left--) {
      TOKEN_SCANNER.lastIndex = at;
      const match = TOKEN_SCANNER.exec(text);
      if (!match) return;
      at = TOKEN_SCANNER.lastIndex;
      yield this.#idOf(match[0].toLowerCase());
    }
  }
}

/**
 * A store is a set of documents indexed by one suffix array over their
 * concatenated token ids, or an FM-index built from it (see
 * `StoreOptions`). Documents are separated by id 0, which no pattern
 * contains, so a match can never cross a document boundary.
 */
export class Store implements SpanSearch {
  readonly name: string;
  readonly documents: SourceDocument[];
  readonly tokenCount: number;
  /** Set when this store is one shard of a larger corpus. */
  readonly shard?: ShardInfo;

  #positions: Positions;
  /** Token id -> value, and value -> id. Id 0 is the separator. */
  #values: string[];
  /** Built on first use: a shard searched through `ShardedStore` never needs it. */
  #vocab?: Map<string, number>;
  /** Document index -> global token index of its first token. */
  #docOffsets: Int32Array;
  #byId = new Map<string, SourceDocument>();

  /** The document with this id, if the store has it. */
  document(id: string): SourceDocument | undefined {
    return this.#byId.get(id);
  }

  /**
   * Index `documents`. `index` is for `Store.load` and `Store.fromBytes`:
   * arrays already built from exactly these documents. To pick a backend,
   * use `Store.build`.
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
    this.#docOffsets = built.docOffsets;
    this.#positions =
      "fm" in built
        ? new FMPositions(
            new FMIndex(built.fm),
            built.docOffsets,
            documents,
            (value) => this.#idOf(value),
          )
        : new SuffixArrayPositions(built);
    if (built.docOffsets.length !== documents.length) {
      throw new Error("index is corrupt: section lengths disagree");
    }
    this.tokenCount = this.#positions.length - documents.length;
  }

  /** Index `documents` with the backend `options` picks. */
  static build(
    name: string,
    documents: SourceDocument[],
    options: StoreOptions = {},
  ): Store {
    return new Store(name, documents, buildIndex(documents, [""], options));
  }

  /** Which index this store searches. */
  get backend(): Backend {
    return this.#positions.backend;
  }

  /** The store as index-file bytes; see `src/index_file.ts`. */
  toBytes(): Uint8Array {
    return encodeIndex(
      {
        name: this.name,
        documents: this.documents,
        index: this.#positions.index(this.#values, this.#docOffsets),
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

  /** Id of a token value, or -1 when the store does not have it. */
  #idOf(value: string): number {
    if (!this.#vocab) {
      this.#vocab = new Map();
      for (let id = 1; id < this.#values.length; id++) {
        this.#vocab.set(this.#values[id], id);
      }
    }
    return this.#vocab.get(value) ?? -1;
  }

  /** Token ids of `pattern`, or null when a value is not in the store. */
  idsOf(pattern: string[]): number[] | null {
    const ids: number[] = [];
    for (const value of pattern) {
      const id = this.#idOf(value);
      if (id < 0) return null;
      ids.push(id);
    }
    return ids;
  }

  /** Token id at a position; 0 is a separator, and past the end reads as one. */
  idAt(position: number): number {
    return this.#positions.idsFrom(position).next().value ?? SEPARATOR;
  }

  /** Token ids from `position` up to the end of its document. */
  idsFrom(position: number): Iterator<number> {
    return this.#positions.idsFrom(position);
  }

  /** The position at a rank in the suffix array. */
  suffixAt(rank: number): number {
    return this.#positions.suffixAt(rank);
  }

  /** Global start positions of every occurrence of `pattern`, or []. */
  occurrences(pattern: string[]): number[] {
    const [lo, hi] = this.#patternRange(pattern);
    const out: number[] = [];
    for (let rank = lo; rank < hi; rank++) out.push(this.suffixAt(rank));
    return out;
  }

  /**
   * The document and token index at a global position (as `occurrences`
   * returns), or null at a separator between documents.
   */
  locate(position: number): { document: string; token: number } | null {
    if (!(position >= 0 && position < this.#positions.length)) return null;
    const docIndex = this.#positions.docAt(position);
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
   * shorter suffix occurs too — so a suffix array binary-searches the
   * length, and an FM-index extends its backward search token by token.
   */
  longestSuffixMatch(context: string[], maxLength: number): number {
    const positions = this.#positions;
    if (positions instanceof FMPositions) {
      const tail = context.slice(Math.max(0, context.length - maxLength));
      return positions.longestSuffix(
        tail.map((value) => this.#idOf(value)),
        maxLength,
      );
    }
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
      spans.push(this.spanAt(this.suffixAt(rank), matchLength, spanTokens));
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
    const docIndex = this.#positions.docAt(spanStart);
    if (docIndex < 0) return null; // Context ended exactly at a document end.
    const read = this.#positions.read(spanStart, docIndex, spanTokens);
    const length = read.values.length;
    if (length === 0) return null;
    const text = this.documents[docIndex].text;
    const texts: string[] = [];
    for (let i = 0; i < length; i++) {
      texts.push(text.slice(read.starts[i], read.ends[i]));
    }
    const start = read.starts[0];
    const end = read.ends[length - 1];
    return {
      values: read.values,
      texts,
      quote: text.slice(start, end),
      source: {
        store: this.name,
        document: this.documents[docIndex].id,
        start,
        end,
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
    return this.#positions.rangeOfIds(patternIds);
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
 * With `backend: "fm-index"`, the suffix array becomes an FM-index and the
 * per-token arrays are dropped.
 */
export function buildIndex(
  documents: SourceDocument[],
  baseVocab: readonly string[] = [""],
  options: StoreOptions = {},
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
  const suffixArray = buildSuffixArray(idArray);
  const backend = options.backend ?? "suffix-array";
  if (backend === "fm-index") {
    const rate = options.sampleRate ?? FM_SAMPLE_RATE;
    if (!(Number.isInteger(rate) && rate >= 1)) {
      throw new Error(`sample rate must be a positive integer, got ${rate}`);
    }
    const fm = FMIndex.build(
      idArray,
      suffixArray,
      Int32Array.from(starts),
      vocab.length,
      rate,
      rate,
    );
    return { backend, vocab, docOffsets, fm: fm.data };
  }
  if (backend !== "suffix-array") {
    throw new Error(
      `unknown backend ${backend}; use "suffix-array" or "fm-index"`,
    );
  }
  return {
    vocab,
    ids: idArray,
    suffixArray,
    starts: Int32Array.from(starts),
    ends: Int32Array.from(ends),
    docOf: Int32Array.from(docOf),
    docOffsets,
  } satisfies SuffixArrayIndex;
}
