/**
 * Suffix array construction by prefix doubling with counting sort.
 *
 * The suffix array is the whole trick behind an infinity-gram engine: sort
 * every suffix of the corpus once, and any context — however long — becomes a
 * contiguous range you can binary-search in O(|context| log n). No n-gram
 * count table is ever materialized, and nothing is trained.
 *
 * Input ids must be non-negative integers. Id 0 is reserved as a document
 * separator. Separators sort before every real token, and before each other
 * in order of position, so comparing two suffixes stops at the first
 * separator: suffixes that agree up to the end of their documents sort by
 * document. That keeps the order the same whether documents are indexed in
 * one store or split across shards.
 */
export function buildSuffixArray(ids) {
    const n = ids.length;
    const sa = new Int32Array(n);
    if (n === 0)
        return sa;
    for (let i = 0; i < n; i++)
        sa[i] = i;
    if (n === 1)
        return sa;
    // Initial ranks: separators get 0, 1, 2, ... by position; real tokens
    // follow, in id order.
    let separators = 0;
    for (let i = 0; i < n; i++)
        if (ids[i] === 0)
            separators++;
    let rank = new Int32Array(n);
    let nextSeparator = 0;
    for (let i = 0; i < n; i++) {
        rank[i] = ids[i] === 0 ? nextSeparator++ : ids[i] + separators - 1;
    }
    const tmp = new Int32Array(n);
    for (let k = 1; k < n; k <<= 1) {
        // Sort by (rank[i], rank[i + k]) with two counting-sort passes.
        countingSort(sa, rank, k, n);
        countingSort(sa, rank, 0, n);
        tmp[sa[0]] = 0;
        let r = 0;
        for (let i = 1; i < n; i++) {
            const prev = sa[i - 1];
            const curr = sa[i];
            const prevSecond = prev + k < n ? rank[prev + k] : -1;
            const currSecond = curr + k < n ? rank[curr + k] : -1;
            if (rank[prev] !== rank[curr] || prevSecond !== currSecond)
                r++;
            tmp[curr] = r;
        }
        rank = Int32Array.from(tmp);
        if (r === n - 1)
            break;
    }
    return sa;
}
/**
 * Stable counting sort of `sa` by the key rank[i + offset] (or -1 past the
 * end of the array). Keys are shifted by one so -1 becomes bucket 0.
 */
function countingSort(sa, rank, offset, n) {
    let maxRank = 0;
    for (let i = 0; i < n; i++)
        if (rank[i] > maxRank)
            maxRank = rank[i];
    // Buckets for keys -1..maxRank, shifted to 0..maxRank+1.
    const buckets = new Int32Array(maxRank + 2);
    const keyOf = (i) => (i + offset < n ? rank[i + offset] + 1 : 0);
    for (let i = 0; i < n; i++)
        buckets[keyOf(sa[i])]++;
    let sum = 0;
    for (let i = 0; i < buckets.length; i++) {
        const count = buckets[i];
        buckets[i] = sum;
        sum += count;
    }
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        const index = sa[i];
        out[buckets[keyOf(index)]++] = index;
    }
    sa.set(out);
}
