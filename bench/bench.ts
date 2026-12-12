/**
 * Generation throughput benchmark.
 *
 *   bun run bench [CORPUS_DIR] [MAX_FILES]
 *
 * Indexes every .md/.txt file under CORPUS_DIR (default: examples/corpus),
 * then continues 50 prompts drawn from the corpus itself (six-token windows,
 * so every prompt is covered) for up to 200 tokens each, greedy and sampled.
 * Tokens are Syzygy tokens: words and single punctuation marks.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine, tokenize } from "../mod.ts";

const root = process.argv[2] ?? "examples/corpus";
const maxFiles = Number(process.argv[3] ?? Infinity);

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

let start = performance.now();
const engine = Engine.fromDocuments(docs);
const buildSeconds = (performance.now() - start) / 1000;
console.log(
  `${docs.length} docs, ${engine.tokenCount.toLocaleString()} tokens, ` +
    `index built in ${buildSeconds.toFixed(2)}s`,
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

for (const temperature of [0, 1]) {
  let emitted = 0;
  let spans = 0;
  let digest = 0;
  start = performance.now();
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
    `  temperature ${temperature}: ${emitted} tokens in ${seconds.toFixed(2)}s = ` +
      `${Math.round(emitted / seconds).toLocaleString()} tokens/s ` +
      `(${(emitted / Math.max(spans, 1)).toFixed(1)} tokens/span, output digest ${digest.toString(16)})`,
  );
}
