/**
 * Index and generation benchmark.
 *
 *   bun run bench [--backend fm-index] [CORPUS_DIR] [MAX_FILES] [SHARDS]
 *
 * Indexes every .md/.txt file under CORPUS_DIR (default: examples/corpus),
 * saves the index to a temp file and loads it back, memory-mapped too where
 * Bun supports it (not on Windows). It also builds the corpus as SHARDS
 * shards (default 4), saves and loads them.
 *
 * Each variant then continues 50 prompts drawn from the corpus itself
 * (six-token windows, so every prompt is covered) for up to 200 tokens each,
 * greedy and sampled. Tokens are Syzygy tokens: words and single punctuation
 * marks. Built, loaded and mapped stores print the same output digests.
 * Sharded ones match too unless a pattern occurs more than 400 times, where
 * each shard samples its own share (see `src/sharded.ts`).
 *
 * `--backend fm-index` builds every variant as an FM-index instead of a
 * suffix array; output digests match the suffix array's.
 *
 * For heap use, see `bench/memory.ts`.
 */
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildShards,
  Engine,
  ShardedStore,
  type SpanSearch,
  Store,
  tokenize,
} from "../mod.ts";

const args = process.argv.slice(2);
const backendAt = args.indexOf("--backend");
const backend =
  backendAt >= 0
    ? (args.splice(backendAt, 2)[1] as "suffix-array" | "fm-index")
    : "suffix-array";
const root = args[0] ?? "examples/corpus";
const maxFiles = Number(args[1] ?? Infinity);
const shardCount = Number(args[2] ?? 4);

async function walk(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    if (out.length >= maxFiles) return;
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, out);
    else if (entry.isFile() && /\.(md|txt)$/.test(entry.name)) out.push(path);
  }
}

const files: string[] = [];
await walk(root, files);
const docs = await Promise.all(
  files.map(async (path) => ({ id: path, text: await readFile(path, "utf8") })),
);

const time = async <T>(fn: () => T | Promise<T>): Promise<[T, string]> => {
  const start = performance.now();
  const value = await fn();
  return [value, `${((performance.now() - start) / 1000).toFixed(2)}s`];
};
const megabytes = (bytes: number) =>
  bytes < 1e6
    ? `${(bytes / 1e3).toFixed(0)} KB`
    : `${(bytes / 1e6).toFixed(1)} MB`;

const [built, buildTime] = await time(() =>
  Store.build("corpus", docs, { backend }),
);
console.log(
  `${docs.length} docs, ${built.tokenCount.toLocaleString()} tokens, ` +
    `${backend} built in ${buildTime}`,
);

const dir = await mkdtemp(join(tmpdir(), "syzygy-bench-"));
const variants: [string, SpanSearch][] = [["built", built]];
try {
  const indexPath = join(dir, "corpus.syz");
  const [, saveTime] = await time(() => built.save(indexPath));
  const [loaded, loadTime] = await time(() => Store.load(indexPath));
  variants.push(["loaded", loaded]);
  let mapped = "mmap not supported here";
  if (process.platform !== "win32") {
    const [store, mmapTime] = await time(() =>
      Store.load(indexPath, { mmap: true }),
    );
    variants.push(["mmap", store]);
    mapped = `mmap-loaded in ${mmapTime}`;
  }
  console.log(
    `  index file ${megabytes(built.toBytes().length)}, saved in ${saveTime}, ` +
      `loaded in ${loadTime}, ${mapped}`,
  );

  const positions = built.tokenCount + docs.length;
  // A little slack, since documents are not split across shards.
  const shardTokens = Math.ceil((positions / shardCount) * 1.01) + 1;
  const [shards, shardTime] = await time(
    () =>
      new ShardedStore(buildShards("corpus", docs, shardTokens, { backend })),
  );
  const shardDir = join(dir, "shards");
  await mkdir(shardDir);
  const paths = await shards.save(shardDir);
  const [loadedShards, shardLoadTime] = await time(() =>
    ShardedStore.load(paths),
  );
  variants.push([`${paths.length} shards`, loadedShards]);
  let shardMapped = "";
  if (process.platform !== "win32") {
    const [store, mmapTime] = await time(() =>
      ShardedStore.load(paths, { mmap: true }),
    );
    variants.push([`${paths.length} shards mmap`, store]);
    shardMapped = `, mmap-loaded in ${mmapTime}`;
  }
  console.log(
    `  ${paths.length} shards built in ${shardTime}, ` +
      `loaded in ${shardLoadTime}${shardMapped}`,
  );

  // Deterministic prompt sampling so runs are comparable.
  let seed = 42;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const prompts: string[] = [];
  while (prompts.length < 50) {
    const doc = docs[Math.floor(random() * docs.length)];
    const tokens = tokenize(doc.text);
    if (tokens.length < 20) continue;
    const i = Math.floor(random() * (tokens.length - 10));
    prompts.push(doc.text.slice(tokens[i].start, tokens[i + 5].end));
  }

  for (const [name, store] of variants) {
    const engine = new Engine([store]);
    for (const temperature of [0, 1]) {
      let emitted = 0;
      let spans = 0;
      let digest = 0;
      const start = performance.now();
      for (const prompt of prompts) {
        const result = engine.generate(prompt, {
          maxTokens: 200,
          temperature,
          seed: 1,
        });
        emitted += tokenize(result.text).length;
        spans += result.spans.length;
        for (let i = 0; i < result.text.length; i++) {
          digest = (digest * 31 + result.text.charCodeAt(i)) >>> 0;
        }
      }
      const seconds = (performance.now() - start) / 1000;
      console.log(
        `  ${name}, temperature ${temperature}: ${emitted} tokens in ${seconds.toFixed(2)}s = ` +
          `${Math.round(emitted / seconds).toLocaleString()} tokens/s ` +
          `(${(emitted / Math.max(spans, 1)).toFixed(1)} tokens/span, output digest ${digest.toString(16)})`,
      );
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
