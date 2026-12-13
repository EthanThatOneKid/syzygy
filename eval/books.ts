/**
 * Source agreement on a bigger corpus: eight public-domain novels from
 * Project Gutenberg, about 1.1M tokens. The core eval's corpus is 807
 * tokens, where one case moves agreement by about 0.03; this checks that a
 * change to generation holds up at scale.
 *
 *   bun run eval/books.ts [DIR] [CASES]
 *
 * Downloads the books into DIR (default .cache/books) on first run and warns
 * if a file no longer matches its pinned SHA-256. CASES (default 2000)
 * prompts are drawn with a fixed seed. Not gated in CI.
 *
 * - in-corpus: every book indexed. Each prompt is the first 5 tokens of a
 *   sentence; a case scores the share of the next 20 source tokens that
 *   greedy decoding reproduces before it first diverges, as in the core
 *   eval's agreement suite.
 * - held-out: the first 90% of each book indexed, prompts from the last
 *   10%. Agreement here is near 0 for any decoder that only copies; it is
 *   reported to catch regressions in refusal and repetition.
 * - long: 300 held-out prompts continued for up to 200 tokens: mean length,
 *   share of distinct token trigrams, and tokens per second.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine, type SourceDocument, tokenize, tokenValues } from "../mod.ts";

const BOOKS: [id: number, sha256: string][] = [
  [11, "01b38ea4c710a84bc18d0bd41271a5a1a92b94e97b2812f4dece97d4a694725e"],
  [74, "74d77384b123a6360db9ab58463cff8b38df8525fbdc6000c81ee388e1f3cf10"],
  [84, "2b97b7f8aad508649481d8dd4f6b54f9b965ddb3ba634e9151c815f537b49e42"],
  [98, "d54c2b80d40a40b982cd88852c6180bb944d95acdb028af3d0e01a1750681784"],
  [345, "96cd16eacdbfebae8fdda5591f66e0cc8ee76be18e0cd1aca02bc00615782d28"],
  [1342, "3f6bb9d6f78e0293b56acd4714dd68cb7d6d1d293402031ce9d5a216bcaf9d75"],
  [1661, "922e2a12ccb43a4c9544c260b2166c6ad2097aeb5957faeee113f173bb857cd0"],
  [2701, "b5e88b71a1cda068e9ab1d94344c9d932338ba6da1a66def97a1aecd9cfcc87d"],
];

const dir = process.argv[2] ?? ".cache/books";
const caseCount = Number(process.argv[3] ?? 2000);
const promptTokens = 5;
const referenceTokens = 20;

async function load(id: number, sha256: string): Promise<SourceDocument> {
  const path = join(dir, `pg${id}.txt`);
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch {
    const url = `https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
    await mkdir(dir, { recursive: true });
    await writeFile(path, bytes);
  }
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
  );
  if (
    Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") !==
    sha256
  ) {
    console.error(`warning: ${path} differs from the pinned copy`);
  }
  // Keep the book, not the license header and footer.
  const text = new TextDecoder().decode(bytes).replace(/\r\n/g, "\n");
  const start = text.indexOf("\n", text.indexOf("*** START")) + 1;
  const end = text.indexOf("*** END");
  return { id: `pg${id}.txt`, text: text.slice(start, end) };
}

let seed = 11;
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 2 ** 32;
};

interface Case {
  prompt: string;
  reference: string[];
}

function drawCases(docs: SourceDocument[], count: number): Case[] {
  const starts: [doc: number, token: number][] = [];
  const tokens = docs.map((d) => tokenize(d.text));
  tokens.forEach((ts, d) => {
    for (let i = 1; i + promptTokens + referenceTokens <= ts.length; i++) {
      if (
        [".", "!", "?"].includes(ts[i - 1].value) &&
        /^[A-Z]/.test(ts[i].text)
      ) {
        starts.push([d, i]);
      }
    }
  });
  return Array.from({ length: count }, () => {
    const [d, i] = starts[Math.floor(random() * starts.length)];
    const ts = tokens[d];
    return {
      prompt: docs[d].text.slice(ts[i].start, ts[i + promptTokens - 1].end),
      reference: ts
        .slice(i + promptTokens, i + promptTokens + referenceTokens)
        .map((t) => t.value),
    };
  });
}

function agreement(engine: Engine, cases: Case[]) {
  let agreed = 0;
  let exact = 0;
  let refused = 0;
  let spans = 0;
  for (const { prompt, reference } of cases) {
    const result = engine.generate(prompt, { maxTokens: referenceTokens });
    const output = tokenValues(result.text);
    let k = 0;
    while (k < reference.length && output[k] === reference[k]) k++;
    agreed += k / reference.length;
    if (k === reference.length) exact++;
    if (result.refused) refused++;
    spans += result.spans.length;
  }
  const n = cases.length;
  return {
    agreement: round(agreed / n),
    exact: round(exact / n),
    refused: round(refused / n),
    spansPerCase: round(spans / n),
  };
}

function long(engine: Engine, cases: Case[]) {
  let tokens = 0;
  let distinct = 0;
  let trigrams = 0;
  const start = performance.now();
  for (const { prompt } of cases) {
    const values = tokenValues(
      engine.generate(prompt, { maxTokens: 200 }).text,
    );
    tokens += values.length;
    const seen = new Set<string>();
    for (let i = 0; i + 3 <= values.length; i++) {
      seen.add(values.slice(i, i + 3).join(" "));
      trigrams++;
    }
    distinct += seen.size;
  }
  return {
    meanTokens: round(tokens / cases.length),
    distinctTrigrams: round(trigrams === 0 ? 1 : distinct / trigrams),
    tokensPerSecond: Math.round(tokens / ((performance.now() - start) / 1000)),
  };
}

const round = (n: number) => Math.round(n * 10000) / 10000;

const books = await Promise.all(BOOKS.map(([id, sha256]) => load(id, sha256)));
const split = books.map((book) => {
  const cut = book.text.lastIndexOf("\n\n", Math.floor(book.text.length * 0.9));
  return [
    { id: book.id, text: book.text.slice(0, cut) },
    { id: `${book.id}:tail`, text: book.text.slice(cut) },
  ];
});

const full = Engine.fromDocuments(books);
const inCorpus = agreement(full, drawCases(books, caseCount));
const heldOutEngine = Engine.fromDocuments(split.map(([head]) => head));
const heldOutCases = drawCases(
  split.map(([, tail]) => tail),
  caseCount,
);
const heldOut = agreement(heldOutEngine, heldOutCases);
console.log(
  JSON.stringify(
    {
      tokens: full.tokenCount,
      cases: caseCount,
      inCorpus,
      heldOut,
      long: long(heldOutEngine, heldOutCases.slice(0, 300)),
    },
    null,
    2,
  ),
);
