import { type CandidateSpan, type LoadOptions, type SourceDocument, type SpanSearch, Store, type StoreOptions } from "./store.ts";
/** Most positions one shard's Int32 arrays can address. */
export declare const MAX_SHARD_TOKENS: number;
/**
 * Split `documents` into shards of at most `shardTokens` positions each
 * (tokens plus one separator per document). Documents are never split, so a
 * document longer than `shardTokens` gets a shard of its own. `options`
 * picks the backend, as for `Store.build`.
 */
export declare function buildShards(name: string, documents: SourceDocument[], shardTokens: number, options?: StoreOptions): Store[];
/**
 * Several shards of one corpus, searched as one store. Positions from
 * `occurrences` and `locate` are corpus-wide: shard after shard, each
 * document followed by one separator, as in a single store.
 */
export declare class ShardedStore implements SpanSearch {
    #private;
    readonly name: string;
    readonly shards: Store[];
    readonly documents: SourceDocument[];
    readonly tokenCount: number;
    constructor(shards: Store[]);
    /**
     * Shard index files of one corpus, in any order. Shards with a shorter
     * vocabulary share the longest one's strings, so the vocabulary is held
     * once.
     */
    static load(paths: string[], options?: LoadOptions): Promise<ShardedStore>;
    /**
     * Write each shard to `dir` as `shard-00000.syz`, `shard-00001.syz`, and
     * so on. Returns the paths written.
     */
    save(dir: string): Promise<string[]>;
    /** The document with this id, if the store has it; the last one wins. */
    document(id: string): SourceDocument | undefined;
    /** Number of occurrences of `pattern`, across every shard. */
    count(pattern: string[]): number;
    /** Corpus-wide start positions of every occurrence, in suffix order. */
    occurrences(pattern: string[]): number[];
    /** The document and token index at a corpus-wide position. */
    locate(position: number): {
        document: string;
        token: number;
    } | null;
    /** As `Store.longestSuffixMatch`, over every shard. */
    longestSuffixMatch(context: string[], maxLength: number): number;
    /**
     * As `Store.candidates`, over every shard: each shard's occurrences are
     * merged in corpus-wide suffix order. Above `maxOccurrences`, each shard
     * samples its share; see the module comment.
     */
    candidates(context: string[], matchLength: number, spanTokens: number, maxOccurrences?: number): CandidateSpan[];
}
/**
 * Split `take` across shards in proportion to `sizes`, largest remainder
 * first (ties to the earlier shard). When `take` is the total, each shard
 * gets its whole size.
 */
export declare function allocate(sizes: number[], take: number): number[];
/** Index files under `dir` (`*.syz`), sorted by name. */
export declare function indexFilesIn(dir: string): Promise<string[]>;
