/**
 * Sharded stores: one logical corpus split across several stores (and index
 * files), searched as one. A shard is an ordinary `Store` over a contiguous
 * run of the corpus's documents, so each one stays under the 2^31-token limit
 * of its Int32 arrays while the corpus as a whole does not.
 *
 * Shards are built in turn with one growing vocabulary, so a token has the
 * same id in every shard, and a suffix compares the same way in any of them.
 * Separators sort by position (see `buildSuffixArray`), so two suffixes that
 * agree up to the end of their documents sort by document, across shards as
 * within one. Merging each shard's part of a suffix-array range therefore
 * gives the range a single store over the same documents would have.
 *
 * The one difference from a single store: when a pattern occurs more than
 * `maxOccurrences` times, a single store samples its whole range evenly, but
 * a sharded store gives each shard a share of the sample in proportion to its
 * count and samples each shard's range evenly. Both are even samples, but not
 * of the same occurrences, so candidates and their counts can differ. At or
 * under `maxOccurrences` every occurrence is read and results are identical.
 */
import { nodeFsPromises, nodePath } from "./builtins.js";
import { buildIndex, groupSpans, readIndex, sampleRanks, Store, } from "./store.js";
import { tokenize } from "./tokenizer.js";
/** Most positions one shard's Int32 arrays can address. */
export const MAX_SHARD_TOKENS = 2 ** 31 - 1;
/**
 * Split `documents` into shards of at most `shardTokens` positions each
 * (tokens plus one separator per document). Documents are never split, so a
 * document longer than `shardTokens` gets a shard of its own. `options`
 * picks the backend, as for `Store.build`.
 */
export function buildShards(name, documents, shardTokens, options = {}) {
    if (!(shardTokens >= 1 && shardTokens <= MAX_SHARD_TOKENS)) {
        throw new Error(`shard size must be between 1 and ${MAX_SHARD_TOKENS} tokens, got ${shardTokens}`);
    }
    const groups = [];
    let current = [];
    let first = 0;
    let size = 0;
    documents.forEach((doc, i) => {
        const tokens = tokenize(doc.text).length + 1;
        if (current.length > 0 && size + tokens > shardTokens) {
            groups.push({ first, docs: current });
            current = [];
            first = i;
            size = 0;
        }
        current.push(doc);
        size += tokens;
    });
    if (current.length > 0 || groups.length === 0) {
        groups.push({ first, docs: current });
    }
    let vocab = [""];
    return groups.map(({ first, docs }, shard) => {
        const index = buildIndex(docs, vocab, options);
        vocab = index.vocab;
        return new Store(name, docs, index, {
            shard,
            shards: groups.length,
            firstDocument: first,
        });
    });
}
/**
 * Several shards of one corpus, searched as one store. Positions from
 * `occurrences` and `locate` are corpus-wide: shard after shard, each
 * document followed by one separator, as in a single store.
 */
export class ShardedStore {
    name;
    shards;
    documents;
    tokenCount;
    /** The shard with the longest vocabulary; every other one is a prefix. */
    #vocab;
    /** Corpus-wide position of each shard's first token. */
    #offsets;
    constructor(shards) {
        if (shards.length === 0) {
            throw new Error("a sharded store needs at least one shard");
        }
        this.name = shards[0].name;
        this.shards = shards;
        let firstDocument = 0;
        let vocab = shards[0];
        shards.forEach((shard, i) => {
            if (shard.name !== this.name) {
                throw new Error(`shard ${i} belongs to store ${shard.name}, not ${this.name}`);
            }
            const info = shard.shard;
            if ((shards.length > 1 || info) &&
                (!info ||
                    info.shard !== i ||
                    info.shards !== shards.length ||
                    info.firstDocument !== firstDocument)) {
                const got = info
                    ? `shard ${info.shard + 1} of ${info.shards}`
                    : "a file that is not a shard";
                throw new Error(`${this.name}: expected shard ${i + 1} of ${shards.length}, got ${got}; pass every shard of one build`);
            }
            firstDocument += shard.documents.length;
            if (shard.vocabSize > vocab.vocabSize)
                vocab = shard;
        });
        for (const shard of shards) {
            const values = shard.vocab;
            for (let id = 1; id < values.length; id++) {
                if (values[id] !== vocab.vocab[id]) {
                    throw new Error(`shards of ${this.name} disagree on token ids; they must come from one build`);
                }
            }
        }
        this.#vocab = vocab;
        this.documents = shards.flatMap((shard) => shard.documents);
        this.tokenCount = shards.reduce((sum, s) => sum + s.tokenCount, 0);
        this.#offsets = [];
        let offset = 0;
        for (const shard of shards) {
            this.#offsets.push(offset);
            offset += shard.tokenCount + shard.documents.length;
        }
    }
    /**
     * Shard index files of one corpus, in any order. Shards with a shorter
     * vocabulary share the longest one's strings, so the vocabulary is held
     * once.
     */
    static async load(paths, options = {}) {
        const files = [];
        for (const path of paths)
            files.push(await readIndex(path, options));
        files.sort((a, b) => (a.shard?.shard ?? 0) - (b.shard?.shard ?? 0));
        let longest = files[0]?.index.vocab ?? [""];
        for (const file of files) {
            if (file.index.vocab.length > longest.length)
                longest = file.index.vocab;
        }
        const shards = files.map((file) => {
            const vocab = file.index.vocab;
            for (let id = 1; id < vocab.length; id++) {
                if (vocab[id] !== longest[id]) {
                    throw new Error(`shards of ${file.name} disagree on token ids; they must come from one build`);
                }
            }
            return new Store(file.name, file.documents, { ...file.index, vocab: longest }, file.shard);
        });
        return new ShardedStore(shards);
    }
    /**
     * Write each shard to `dir` as `shard-00000.syz`, `shard-00001.syz`, and
     * so on. Returns the paths written.
     */
    async save(dir) {
        const { writeFile } = nodeFsPromises("ShardedStore.save");
        const { join } = nodePath("ShardedStore.save");
        const paths = [];
        for (const [i, shard] of this.shards.entries()) {
            const path = join(dir, `shard-${String(i).padStart(5, "0")}.syz`);
            await writeFile(path, shard.toBytes());
            paths.push(path);
        }
        return paths;
    }
    /** The document with this id, if the store has it; the last one wins. */
    document(id) {
        for (let i = this.shards.length - 1; i >= 0; i--) {
            const doc = this.shards[i].document(id);
            if (doc)
                return doc;
        }
        return undefined;
    }
    /** Number of occurrences of `pattern`, across every shard. */
    count(pattern) {
        const ids = this.#idsOf(pattern);
        if (!ids)
            return 0;
        let total = 0;
        for (const shard of this.shards) {
            const [lo, hi] = shard.rangeOfIds(ids);
            total += hi - lo;
        }
        return total;
    }
    /** Corpus-wide start positions of every occurrence, in suffix order. */
    occurrences(pattern) {
        const ids = this.#idsOf(pattern);
        if (!ids)
            return [];
        const lists = this.shards.map((shard, s) => {
            const [lo, hi] = shard.rangeOfIds(ids);
            const list = [];
            for (let rank = lo; rank < hi; rank++) {
                list.push({ shard: s, position: shard.suffixAt(rank) });
            }
            return list;
        });
        return this.#merge(lists, ids.length).map((hit) => this.#offsets[hit.shard] + hit.position);
    }
    /** The document and token index at a corpus-wide position. */
    locate(position) {
        let lo = 0;
        let hi = this.shards.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.#offsets[mid] <= position)
                lo = mid;
            else
                hi = mid - 1;
        }
        return this.shards[lo].locate(position - this.#offsets[lo]);
    }
    /** As `Store.longestSuffixMatch`, over every shard. */
    longestSuffixMatch(context, maxLength) {
        let lo = 0;
        let hi = Math.min(context.length, maxLength);
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (this.count(context.slice(context.length - mid)) > 0)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo;
    }
    /**
     * As `Store.candidates`, over every shard: each shard's occurrences are
     * merged in corpus-wide suffix order. Above `maxOccurrences`, each shard
     * samples its share; see the module comment.
     */
    candidates(context, matchLength, spanTokens, maxOccurrences = 400) {
        if (matchLength <= 0)
            return [];
        const ids = this.#idsOf(context.slice(context.length - matchLength));
        if (!ids)
            return [];
        const ranges = this.shards.map((shard) => shard.rangeOfIds(ids));
        const sizes = ranges.map(([lo, hi]) => hi - lo);
        const total = sizes.reduce((sum, n) => sum + n, 0);
        if (total === 0)
            return [];
        const shares = allocate(sizes, Math.min(total, maxOccurrences));
        const lists = this.shards.map((shard, s) => shares[s] === 0
            ? []
            : sampleRanks(ranges[s][0], ranges[s][1], shares[s]).map((rank) => ({ shard: s, position: shard.suffixAt(rank) })));
        const hits = this.#merge(lists, matchLength);
        return groupSpans(hits.map((hit) => this.shards[hit.shard].spanAt(hit.position, matchLength, spanTokens)), matchLength);
    }
    #idsOf(pattern) {
        if (pattern.length === 0)
            return null;
        return this.#vocab.idsOf(pattern);
    }
    /**
     * Merge per-shard lists, each already in suffix order, into corpus-wide
     * suffix order. Every hit starts with the same `skip` tokens.
     */
    #merge(lists, skip) {
        // Each hit's ids after the pattern, read as far as a comparison needs.
        const read = new Map();
        const idAt = (hit, o) => {
            let entry = read.get(hit);
            if (!entry) {
                const rest = this.shards[hit.shard].idsFrom(hit.position + skip);
                entry = { ids: [], rest };
                read.set(hit, entry);
            }
            while (entry.ids.length <= o) {
                const next = entry.rest.next();
                if (next.done)
                    return 0;
                entry.ids.push(next.value);
            }
            return entry.ids[o];
        };
        const compare = (a, b) => {
            for (let o = 0;; o++) {
                const i = idAt(a, o);
                const j = idAt(b, o);
                if (i === 0 || j === 0) {
                    // A separator sorts before any token, and before a later one.
                    if (i !== 0)
                        return 1;
                    if (j !== 0)
                        return -1;
                    return a.shard !== b.shard
                        ? a.shard - b.shard
                        : a.position - b.position;
                }
                if (i !== j)
                    return i - j;
            }
        };
        let pending = lists.filter((list) => list.length > 0);
        if (pending.length === 0)
            return [];
        while (pending.length > 1) {
            const next = [];
            for (let i = 0; i < pending.length; i += 2) {
                next.push(i + 1 < pending.length
                    ? mergeTwo(pending[i], pending[i + 1], compare)
                    : pending[i]);
            }
            pending = next;
        }
        return pending[0];
    }
}
function mergeTwo(a, b, compare) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        out.push(compare(a[i], b[j]) <= 0 ? a[i++] : b[j++]);
    }
    while (i < a.length)
        out.push(a[i++]);
    while (j < b.length)
        out.push(b[j++]);
    return out;
}
/**
 * Split `take` across shards in proportion to `sizes`, largest remainder
 * first (ties to the earlier shard). When `take` is the total, each shard
 * gets its whole size.
 */
export function allocate(sizes, take) {
    const total = sizes.reduce((sum, n) => sum + n, 0);
    if (total === 0)
        return sizes.map(() => 0);
    const quotas = sizes.map((n) => (take * n) / total);
    const shares = quotas.map(Math.floor);
    let left = take - shares.reduce((sum, n) => sum + n, 0);
    const order = quotas
        .map((q, i) => ({ i, rest: q - Math.floor(q) }))
        .sort((a, b) => b.rest - a.rest || a.i - b.i);
    for (const { i } of order) {
        if (left === 0)
            break;
        shares[i]++;
        left--;
    }
    return shares;
}
/** Index files under `dir` (`*.syz`), sorted by name. */
export async function indexFilesIn(dir) {
    const { readdir } = nodeFsPromises("indexFilesIn");
    const { join } = nodePath("indexFilesIn");
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".syz"))
        .map((entry) => entry.name)
        .sort()
        .map((name) => join(dir, name));
}
