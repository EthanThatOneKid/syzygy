/**
 * An FM-index over a store's token ids: the Burrows-Wheeler transform in a
 * wavelet matrix, plus a sampled suffix array to recover positions.
 *
 * It answers the same two questions as a suffix array, in less space:
 *
 * - **Range.** Which suffix-array rows start with a pattern? Backward search
 *   reads the pattern right to left, one rank query per token per level.
 * - **Locate.** Which position does a row start at? Walk LF steps back to a
 *   sampled row, at most `sampleRate - 1` of them.
 *
 * The rows are exactly the suffix array's (built from it), so ranges and
 * positions equal the suffix-array backend's. Separators (id 0) sort by
 * position, so LF over a separator would be wrong; every row whose suffix
 * starts a document is sampled, so locate never steps over one, and
 * patterns never contain id 0.
 *
 * It holds no token ids in position order. A store reads forward by
 * re-tokenizing its document text from `textSamples`, the character offset
 * of every `textSampleRate`-th token.
 */

/** Bits per rank block. Each block is a cumulative count plus 8 words. */
const BLOCK_BITS = 256;
const BLOCK_WORDS = 9;

/** Words for a rank-ready bitvector of `n` bits. */
function bitvectorWords(n: number): number {
  return (Math.floor(n / BLOCK_BITS) + 1) * BLOCK_WORDS;
}

function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}

function setBit(words: Uint32Array, base: number, i: number): void {
  const at =
    base + Math.floor(i / BLOCK_BITS) * BLOCK_WORDS + 1 + ((i >>> 5) & 7);
  words[at] |= 1 << (i & 31);
}

/** Fill each block's cumulative count. */
function finishRanks(words: Uint32Array, base: number, n: number): void {
  let total = 0;
  const blocks = Math.floor(n / BLOCK_BITS) + 1;
  for (let b = 0; b < blocks; b++) {
    const at = base + b * BLOCK_WORDS;
    words[at] = total;
    for (let k = 1; k < BLOCK_WORDS; k++) total += popcount(words[at + k]);
  }
}

/** Ones in bits [0, i). */
function rank1(words: Uint32Array, base: number, i: number): number {
  const at = base + Math.floor(i / BLOCK_BITS) * BLOCK_WORDS;
  let r = words[at];
  const w = (i >>> 5) & 7;
  for (let k = 1; k <= w; k++) r += popcount(words[at + k]);
  const bits = i & 31;
  if (bits !== 0) r += popcount(words[at + 1 + w] & (-1 >>> (32 - bits)));
  return r;
}

function bitAt(words: Uint32Array, base: number, i: number): number {
  const at =
    base + Math.floor(i / BLOCK_BITS) * BLOCK_WORDS + 1 + ((i >>> 5) & 7);
  return (words[at] >>> (i & 31)) & 1;
}

/** Default sample rates: one in 16 rows for locate, one in 16 tokens for text. */
export const FM_SAMPLE_RATE = 16;
export const FM_TEXT_SAMPLE_RATE = 16;

/** The arrays an FM-index saves and loads, all flat. */
export interface FMIndexData {
  /** Positions: tokens plus one separator per document. */
  length: number;
  /** Symbols: the store's vocabulary size, separator included. */
  sigma: number;
  /** Bits per symbol in the wavelet matrix. */
  levels: number;
  /** Every row whose position is a multiple of this is sampled. */
  sampleRate: number;
  /** `textSamples` holds every this-many-th token's character offset. */
  textSampleRate: number;
  /** Zeros at each wavelet-matrix level. */
  zeros: number[];
  /** How often each symbol occurs. */
  counts: Int32Array;
  /** The wavelet matrix: `levels` rank-ready bitvectors of `length` bits. */
  matrix: Uint32Array;
  /** Rank-ready bitvector marking sampled rows. */
  sampled: Uint32Array;
  /** Position of each sampled row, in row order. */
  samples: Int32Array;
  /** Character offset of the token at each `textSampleRate`-th position. */
  textSamples: Int32Array;
}

/** Search structure over one store's token ids; see the module comment. */
export class FMIndex {
  readonly data: FMIndexData;
  readonly #matrix: Uint32Array;
  readonly #sampled: Uint32Array;
  readonly #samples: Int32Array;
  readonly #zeros: Int32Array;
  readonly #levels: number;
  readonly #stride: number;
  /** First row of each symbol's block. */
  readonly #first: Int32Array;
  /** LF(i) = #lfBase[c] + the position i reaches at the bottom level. */
  readonly #lfBase: Int32Array;

  constructor(data: FMIndexData) {
    const { length, sigma, levels, counts } = data;
    if (
      counts.length !== sigma ||
      data.zeros.length !== levels ||
      data.matrix.length !== levels * bitvectorWords(length) ||
      data.sampled.length !== bitvectorWords(length) ||
      data.textSamples.length !== Math.ceil(length / data.textSampleRate) ||
      sigma > 2 ** levels ||
      data.samples.length !== rank1(data.sampled, 0, length)
    ) {
      throw new Error("index is corrupt: FM-index sections disagree");
    }
    this.data = data;
    this.#matrix = data.matrix;
    this.#sampled = data.sampled;
    this.#samples = data.samples;
    this.#zeros = Int32Array.from(data.zeros);
    this.#levels = levels;
    this.#stride = bitvectorWords(length);

    this.#first = new Int32Array(sigma);
    let sum = 0;
    for (let c = 0; c < sigma; c++) {
      this.#first[c] = sum;
      sum += counts[c];
    }
    if (sum !== length) {
      throw new Error("index is corrupt: FM-index sections disagree");
    }
    // At the bottom level, symbols sit in order of their bit-reversed ids.
    const order = Array.from({ length: sigma }, (_, c) => c).sort(
      (a, b) => reverseBits(a, levels) - reverseBits(b, levels),
    );
    const bottom = new Int32Array(sigma);
    let at = 0;
    for (const c of order) {
      bottom[c] = at;
      at += counts[c];
    }
    this.#lfBase = new Int32Array(sigma);
    for (let c = 0; c < sigma; c++)
      this.#lfBase[c] = this.#first[c] - bottom[c];
  }

  /**
   * Build from token ids (each document followed by separator 0), their
   * suffix array, and each token's character offset.
   */
  static build(
    ids: Int32Array,
    suffixArray: Int32Array,
    starts: Int32Array,
    sigma: number,
    sampleRate = FM_SAMPLE_RATE,
    textSampleRate = FM_TEXT_SAMPLE_RATE,
  ): FMIndex {
    const n = ids.length;
    const levels = Math.max(1, 32 - Math.clz32(Math.max(sigma - 1, 1)));
    const counts = new Int32Array(sigma);
    let current = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const c = ids[suffixArray[i] === 0 ? n - 1 : suffixArray[i] - 1];
      current[i] = c;
      counts[c]++;
    }

    const sampled = new Uint32Array(bitvectorWords(n));
    let sampleCount = 0;
    for (let i = 0; i < n; i++) {
      if (suffixArray[i] % sampleRate === 0 || current[i] === 0) {
        setBit(sampled, 0, i);
        sampleCount++;
      }
    }
    finishRanks(sampled, 0, n);
    const samples = new Int32Array(sampleCount);
    for (let i = 0, k = 0; i < n; i++) {
      if (bitAt(sampled, 0, i)) samples[k++] = suffixArray[i];
    }

    const stride = bitvectorWords(n);
    const matrix = new Uint32Array(levels * stride);
    const zeros: number[] = [];
    let next = new Int32Array(n);
    for (let l = 0; l < levels; l++) {
      const shift = levels - 1 - l;
      let zeroCount = 0;
      for (let i = 0; i < n; i++) {
        if ((current[i] >>> shift) & 1) setBit(matrix, l * stride, i);
        else zeroCount++;
      }
      finishRanks(matrix, l * stride, n);
      zeros.push(zeroCount);
      // Stable partition: zeros first, then ones.
      let z = 0;
      let o = zeroCount;
      for (let i = 0; i < n; i++) {
        if ((current[i] >>> shift) & 1) next[o++] = current[i];
        else next[z++] = current[i];
      }
      [current, next] = [next, current];
    }

    const textSamples = new Int32Array(Math.ceil(n / textSampleRate));
    for (let j = 0; j < textSamples.length; j++) {
      textSamples[j] = starts[j * textSampleRate];
    }
    return new FMIndex({
      length: n,
      sigma,
      levels,
      sampleRate,
      textSampleRate,
      zeros,
      counts,
      matrix,
      sampled,
      samples,
      textSamples,
    });
  }

  get length(): number {
    return this.data.length;
  }

  /** Rows [lo, hi) whose suffixes start with `ids`; all rows for []. */
  range(ids: number[]): [number, number] {
    let lo = 0;
    let hi = this.data.length;
    for (let k = ids.length - 1; k >= 0 && lo < hi; k--) {
      const c = ids[k];
      if (!(c > 0 && c < this.data.sigma)) return [0, 0];
      lo = this.#first[c] + this.#rank(c, lo);
      hi = this.#first[c] + this.#rank(c, hi);
    }
    return lo < hi ? [lo, hi] : [0, 0];
  }

  /**
   * Length of the longest suffix of `ids` (up to `maxLength`) that occurs.
   * `ids` may hold -1 for a token the store does not have.
   */
  longestSuffix(ids: number[], maxLength: number): number {
    let lo = 0;
    let hi = this.data.length;
    let length = 0;
    for (let k = ids.length - 1; k >= 0 && length < maxLength; k--) {
      const c = ids[k];
      if (!(c > 0 && c < this.data.sigma)) break;
      const nextLo = this.#first[c] + this.#rank(c, lo);
      const nextHi = this.#first[c] + this.#rank(c, hi);
      if (nextLo >= nextHi) break;
      lo = nextLo;
      hi = nextHi;
      length++;
    }
    return length;
  }

  /** The position whose suffix is at `row`. */
  suffixAt(row: number): number {
    let steps = 0;
    while (!bitAt(this.#sampled, 0, row)) {
      row = this.#lf(row);
      steps++;
    }
    return this.#samples[rank1(this.#sampled, 0, row)] + steps;
  }

  /** Occurrences of symbol `c` in BWT rows [0, i). */
  #rank(c: number, i: number): number {
    const matrix = this.#matrix;
    const levels = this.#levels;
    let p = i;
    for (let l = 0; l < levels; l++) {
      const ones = rank1(matrix, l * this.#stride, p);
      p = (c >>> (levels - 1 - l)) & 1 ? this.#zeros[l] + ones : p - ones;
    }
    return p - (this.#first[c] - this.#lfBase[c]);
  }

  /** The row of the suffix one position before `row`'s. */
  #lf(row: number): number {
    const matrix = this.#matrix;
    const levels = this.#levels;
    let p = row;
    let c = 0;
    for (let l = 0; l < levels; l++) {
      const base = l * this.#stride;
      const ones = rank1(matrix, base, p);
      if (bitAt(matrix, base, p)) {
        c = (c << 1) | 1;
        p = this.#zeros[l] + ones;
      } else {
        c <<= 1;
        p -= ones;
      }
    }
    return this.#lfBase[c] + p;
  }
}

function reverseBits(x: number, bits: number): number {
  let r = 0;
  for (let i = 0; i < bits; i++) r = (r << 1) | ((x >>> i) & 1);
  return r;
}
