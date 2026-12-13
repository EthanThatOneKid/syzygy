/**
 * Write a synthetic corpus for benchmarks.
 *
 *   bun run bench/make_corpus.ts DIR TOKENS
 *
 * Random sentences over a 20,000-word Zipf vocabulary, in files of about 530
 * tokens; a third of the files use CRLF line endings. Seeded, so the same
 * arguments always write the same files.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2];
const target = Number(process.argv[3]);
if (!dir || !(target > 0)) {
  console.error("usage: bun run bench/make_corpus.ts DIR TOKENS");
  process.exit(1);
}

let seed = 7;
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 2 ** 32;
};

const letters = "abcdefghijklmnopqrstuvwxyz";
const words: string[] = [];
const seen = new Set<string>();
while (words.length < 20000) {
  const length = 2 + Math.floor(random() * 8);
  let word = "";
  for (let i = 0; i < length; i++) word += letters[Math.floor(random() * 26)];
  if (!seen.has(word)) {
    seen.add(word);
    words.push(word);
  }
}
// Zipf: P(rank r) is proportional to 1/r. Sample by inverting the CDF.
const cdf = new Float64Array(words.length);
let sum = 0;
for (let r = 0; r < words.length; r++) cdf[r] = sum += 1 / (r + 1);
const word = () => {
  const x = random() * sum;
  let lo = 0;
  let hi = words.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return words[lo];
};

await mkdir(dir, { recursive: true });
let tokens = 0;
let files = 0;
while (tokens < target) {
  const newline = files % 3 === 0 ? "\r\n" : "\n";
  const lines: string[] = [];
  let fileTokens = 0;
  while (fileTokens < 530) {
    const length = 5 + Math.floor(random() * 15);
    const sentence = Array.from({ length }, word);
    sentence[0] = sentence[0][0].toUpperCase() + sentence[0].slice(1);
    lines.push(`${sentence.join(" ")}.`);
    fileTokens += length + 1;
  }
  await writeFile(
    join(dir, `doc-${String(files).padStart(6, "0")}.txt`),
    lines.join(newline) + newline,
  );
  tokens += fileTokens;
  files++;
}
console.log(
  `wrote ${files} files, about ${tokens.toLocaleString()} tokens, to ${dir}`,
);
