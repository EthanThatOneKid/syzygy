/**
 * Load time and memory of one index, in a fresh process.
 *
 *   bun run bench/memory.ts [--mmap] INDEX_PATH...
 *
 * Loads one index file, or several shards, then prints the load time and,
 * after garbage collection, the JS heap, ArrayBuffer memory and resident set
 * size. It then generates 200 tokens from 20 prompts and prints the same
 * again. A memory-mapped index keeps its arrays in the OS page cache, so
 * they count toward resident pages only once read, and the OS can drop them.
 */
import { Engine, ShardedStore, tokenize } from "../mod.ts";

const args = process.argv.slice(2);
const mmap = args.includes("--mmap");
const paths = args.filter((arg) => arg !== "--mmap");
if (paths.length === 0) {
  console.error("usage: bun run bench/memory.ts [--mmap] INDEX_PATH...");
  process.exit(1);
}

const memory = () => {
  Bun.gc(true);
  const usage = process.memoryUsage();
  const mb = (bytes: number) => Math.round(bytes / 1e6);
  return {
    heapMB: mb(usage.heapUsed),
    arrayBuffersMB: mb(usage.arrayBuffers),
    rssMB: mb(usage.rss),
  };
};

const before = memory();
const start = performance.now();
const sharded = await ShardedStore.load(paths, { mmap });
const store = sharded.shards.length === 1 ? sharded.shards[0] : sharded;
const loadSeconds = (performance.now() - start) / 1000;
const loaded = memory();

let seed = 42;
const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const engine = new Engine([store]);
let emitted = 0;
const genStart = performance.now();
for (let n = 0; n < 20;) {
  const doc = store.documents[Math.floor(random() * store.documents.length)];
  const tokens = tokenize(doc.text);
  if (tokens.length < 20) continue;
  const i = Math.floor(random() * (tokens.length - 10));
  const prompt = doc.text.slice(tokens[i].start, tokens[i + 5].end);
  emitted += tokenize(engine.generate(prompt, { maxTokens: 200 }).text).length;
  n++;
}
const genSeconds = (performance.now() - genStart) / 1000;

console.log(
  JSON.stringify({
    mmap,
    files: paths.length,
    tokens: store.tokenCount,
    loadSeconds: Number(loadSeconds.toFixed(2)),
    baseline: before,
    loaded,
    afterGenerate: memory(),
    tokensPerSecond: Math.round(emitted / genSeconds),
  }),
);
