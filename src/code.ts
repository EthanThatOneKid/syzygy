import type { SourceDocument } from "./store.ts";
import { keywords } from "./tokenizer.ts";

/**
 * The code lane: retrieve candidate implementations from the corpus, then
 * choose by execution. The first candidate that passes every test wins;
 * when every candidate fails, the lane refuses rather than shipping
 * unverified code.
 */
export interface CodeCandidate {
  code: string;
  language: string;
  source: { document: string; start: number; end: number };
  /** Keyword overlap with the query; higher is more relevant. */
  relevance: number;
}

export interface CodeTest {
  /** A JavaScript expression, e.g. "isPalindrome('racecar')". */
  call: string;
  /** Expected value, compared by JSON equality. */
  expected: unknown;
}

export interface CodeRunResult {
  passed: boolean;
  output: string;
}

/** Runs candidate code against tests. Injectable for testing. */
export type CodeRunner = (
  candidate: CodeCandidate,
  tests: CodeTest[],
) => Promise<CodeRunResult>;

export interface VerifiedCode {
  candidate: CodeCandidate;
  testsPassed: number;
  /** Candidates that were tried and failed before this one. */
  rejected: number;
}

const FENCED = /```(\w*)\n([\s\S]*?)```/g;
const FUNCTION_DECL =
  /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g;

/**
 * Extract code candidates from documents: fenced code blocks, plus bare
 * function declarations (brace-matched) outside fences. Ranked by keyword
 * overlap between the query and the code plus its surrounding prose.
 */
export function extractCodeCandidates(
  documents: SourceDocument[],
  query: string,
): CodeCandidate[] {
  const queryWords = keywords(query);
  const candidates: CodeCandidate[] = [];

  for (const doc of documents) {
    const fencedRanges: [number, number][] = [];
    for (const match of doc.text.matchAll(FENCED)) {
      const start = match.index ?? 0;
      const code = match[2].replace(/\n$/, "");
      fencedRanges.push([start, start + match[0].length]);
      candidates.push({
        code,
        language: match[1] || "text",
        source: { document: doc.id, start, end: start + match[0].length },
        relevance: relevance(queryWords, surrounding(doc.text, start) + code),
      });
    }

    for (const match of doc.text.matchAll(FUNCTION_DECL)) {
      const start = match.index ?? 0;
      if (fencedRanges.some(([lo, hi]) => start >= lo && start < hi)) {
        continue;
      }
      const openBrace = start + match[0].length - 1;
      const end = matchBrace(doc.text, openBrace);
      if (end === -1) continue;
      const code = doc.text.slice(start, end + 1);
      candidates.push({
        code,
        language: "javascript",
        source: { document: doc.id, start, end: end + 1 },
        relevance: relevance(queryWords, surrounding(doc.text, start) + code),
      });
    }
  }

  return candidates
    .filter((candidate) => candidate.relevance > 0)
    .sort((a, b) => b.relevance - a.relevance);
}

/**
 * Try candidates in relevance order until one passes every test.
 * Returns null when no candidate verifies.
 */
export async function verifyCode(
  candidates: CodeCandidate[],
  tests: CodeTest[],
  runner: CodeRunner = denoSandboxRunner,
): Promise<VerifiedCode | null> {
  let rejected = 0;
  for (const candidate of candidates) {
    const result = await runner(candidate, tests);
    if (result.passed) {
      return { candidate, testsPassed: tests.length, rejected };
    }
    rejected++;
  }
  return null;
}

/**
 * Run candidate code in a child Deno process with no permissions granted:
 * no file, network, environment, or subprocess access. The harness compares
 * each test call's result against its expected value by JSON equality.
 *
 * The candidate code and the test expressions are both treated as untrusted
 * input to the sandbox; the only thing that crosses back is pass/fail and
 * the child's output.
 */
export const denoSandboxRunner: CodeRunner = async (candidate, tests) => {
  const harness = `
${candidate.code}
const __tests = ${JSON.stringify(tests.map((t) => t.expected))};
const __calls = [${tests.map((t) => `() => (${t.call})`).join(", ")}];
let __passed = 0;
for (let i = 0; i < __calls.length; i++) {
  let actual;
  try {
    actual = await __calls[i]();
  } catch (error) {
    console.log("test " + i + " threw: " + error);
    continue;
  }
  if (JSON.stringify(actual) === JSON.stringify(__tests[i])) {
    __passed++;
  } else {
    console.log(
      "test " + i + ": expected " + JSON.stringify(__tests[i]) +
        ", got " + JSON.stringify(actual),
    );
  }
}
console.log(__passed + "/" + __calls.length + " passed");
if (__passed !== __calls.length) Deno.exit(1);
`;
  const dir = await Deno.makeTempDir({ prefix: "syzygy-sandbox-" });
  const file = `${dir}/candidate.ts`;
  try {
    await Deno.writeTextFile(file, harness);
    const command = new Deno.Command(Deno.execPath(), {
      args: ["run", "--no-prompt", "--quiet", file],
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(10_000),
    });
    const output = await command.output();
    const decoder = new TextDecoder();
    return {
      passed: output.success,
      output: decoder.decode(output.stdout) + decoder.decode(output.stderr),
    };
  } catch (error) {
    return { passed: false, output: String(error) };
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
};

function relevance(queryWords: Set<string>, text: string): number {
  if (queryWords.size === 0) return 0;
  const words = keywords(text);
  // Also split camelCase identifiers so "palindrome" matches isPalindrome.
  for (const identifier of text.match(/[A-Za-z_$][\w$]*/g) ?? []) {
    for (const part of identifier.split(/(?<=[a-z])(?=[A-Z])|_/)) {
      words.add(part.toLowerCase());
    }
  }
  let overlap = 0;
  for (const word of queryWords) if (words.has(word)) overlap++;
  return overlap / queryWords.size;
}

function surrounding(text: string, index: number): string {
  return text.slice(Math.max(0, index - 400), index);
}

/** Index of the brace matching the one at `open`, or -1. */
function matchBrace(text: string, open: number): number {
  let depth = 0;
  let inString: string | null = null;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === inString) inString = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") inString = char;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
