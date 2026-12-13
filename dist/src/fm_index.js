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
function bitvectorWords(n) {
    return (Math.floor(n / BLOCK_BITS) + 1) * BLOCK_WORDS;
}
function popcount(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return Math.imul(x, 0x01010101) >>> 24;
}
function setBit(words, base, i) {
    const at = base + Math.floor(i / BLOCK_BITS) * BLOCK_WORDS + 1 + ((i >>> 5) & 7);
    words[at] |= 1 << (i & 31);
}
/** Fill each block's cumulative count. */
function finishRanks(words, base, n) {
    let total = 0;
    const blocks = Math.floor(n / BLOCK_BITS) + 1;
    for (let b = 0; b < blocks; b++) {
        const at = base + b * BLOCK_WORDS;
        words[at] = total;
        for (let k = 1; k < BLOCK_WORDS; k++)
            total += popcount(words[at + k]);
    }
}
/** Ones in bits [0, i). */
function rank1(words, base, i) {
    const at = base + Math.floor(i / BLOCK_BITS) * BLOCK_WORDS;
    let r = words[at];
    const w = (i >>> 5) & 7;
    for (let k = 1; k <= w; k++)
        r += popcount(words[at + k]);
    const bits = i & 31;
    if (bits !== 0)
        r += popcount(words[at + 1 + w] & (-1 >>> (32 - bits)));
    return r;
}
function bitAt(words, base, i) {
    const at = base + Math.floor(i / BLOCK_BITS) * BLOCK_WORDS + 1 + ((i >>> 5) & 7);
    return (words[at] >>> (i & 31)) & 1;
}
/** Default sample rates: one in 16 rows for locate, one in 16 tokens for text. */
export const FM_SAMPLE_RATE = 16;
export const FM_TEXT_SAMPLE_RATE = 16;
/** Search structure over one store's token ids; see the module comment. */
export class FMIndex {
    data;
    #matrix;
    #sampled;
    #samples;
    #zeros;
    #levels;
    #stride;
    /** First row of each symbol's block. */
    #first;
    /** LF(i) = #lfBase[c] + the position i reaches at the bottom level. */
    #lfBase;
    constructor(data) {
        const { length, sigma, levels, counts } = data;
        if (counts.length !== sigma ||
            data.zeros.length !== levels ||
            data.matrix.length !== levels * bitvectorWords(length) ||
            data.sampled.length !== bitvectorWords(length) ||
            data.textSamples.length !== Math.ceil(length / data.textSampleRate) ||
            sigma > 2 ** levels ||
            data.samples.length !== rank1(data.sampled, 0, length)) {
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
        const order = Array.from({ length: sigma }, (_, c) => c).sort((a, b) => reverseBits(a, levels) - reverseBits(b, levels));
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
    static build(ids, suffixArray, starts, sigma, sampleRate = FM_SAMPLE_RATE, textSampleRate = FM_TEXT_SAMPLE_RATE) {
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
            if (bitAt(sampled, 0, i))
                samples[k++] = suffixArray[i];
        }
        const stride = bitvectorWords(n);
        const matrix = new Uint32Array(levels * stride);
        const zeros = [];
        let next = new Int32Array(n);
        for (let l = 0; l < levels; l++) {
            const shift = levels - 1 - l;
            let zeroCount = 0;
            for (let i = 0; i < n; i++) {
                if ((current[i] >>> shift) & 1)
                    setBit(matrix, l * stride, i);
                else
                    zeroCount++;
            }
            finishRanks(matrix, l * stride, n);
            zeros.push(zeroCount);
            // Stable partition: zeros first, then ones.
            let z = 0;
            let o = zeroCount;
            for (let i = 0; i < n; i++) {
                if ((current[i] >>> shift) & 1)
                    next[o++] = current[i];
                else
                    next[z++] = current[i];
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
    get length() {
        return this.data.length;
    }
    /** Rows [lo, hi) whose suffixes start with `ids`; all rows for []. */
    range(ids) {
        let lo = 0;
        let hi = this.data.length;
        for (let k = ids.length - 1; k >= 0 && lo < hi; k--) {
            const c = ids[k];
            if (!(c > 0 && c < this.data.sigma))
                return [0, 0];
            lo = this.#first[c] + this.#rank(c, lo);
            hi = this.#first[c] + this.#rank(c, hi);
        }
        return lo < hi ? [lo, hi] : [0, 0];
    }
    /**
     * Length of the longest suffix of `ids` (up to `maxLength`) that occurs.
     * `ids` may hold -1 for a token the store does not have.
     */
    longestSuffix(ids, maxLength) {
        let lo = 0;
        let hi = this.data.length;
        let length = 0;
        for (let k = ids.length - 1; k >= 0 && length < maxLength; k--) {
            const c = ids[k];
            if (!(c > 0 && c < this.data.sigma))
                break;
            const nextLo = this.#first[c] + this.#rank(c, lo);
            const nextHi = this.#first[c] + this.#rank(c, hi);
            if (nextLo >= nextHi)
                break;
            lo = nextLo;
            hi = nextHi;
            length++;
        }
        return length;
    }
    /** The position whose suffix is at `row`. */
    suffixAt(row) {
        let steps = 0;
        while (!bitAt(this.#sampled, 0, row)) {
            row = this.#lf(row);
            steps++;
        }
        return this.#samples[rank1(this.#sampled, 0, row)] + steps;
    }
    /** Occurrences of symbol `c` in BWT rows [0, i). */
    #rank(c, i) {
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
    #lf(row) {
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
            }
            else {
                c <<= 1;
                p -= ones;
            }
        }
        return this.#lfBase[c] + p;
    }
}
function reverseBits(x, bits) {
    let r = 0;
    for (let i = 0; i < bits; i++)
        r = (r << 1) | ((x >>> i) & 1);
    return r;
}
