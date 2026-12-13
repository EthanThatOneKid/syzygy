import type { SourceDocument } from "./store.ts";
/**
 * The code lane: retrieve candidate implementations from the corpus, then
 * choose by execution. The first candidate that passes every test wins;
 * when every candidate fails, the lane refuses rather than shipping
 * unverified code.
 */
export interface CodeCandidate {
    code: string;
    language: string;
    source: {
        document: string;
        start: number;
        end: number;
    };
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
export type CodeRunner = (candidate: CodeCandidate, tests: CodeTest[]) => Promise<CodeRunResult>;
export interface VerifiedCode {
    candidate: CodeCandidate;
    testsPassed: number;
    /** Candidates that were tried and failed before this one. */
    rejected: number;
}
/**
 * Extract code candidates from documents: fenced code blocks, plus bare
 * function declarations (brace-matched) outside fences. Ranked by keyword
 * overlap between the query and the code plus its surrounding prose.
 */
export declare function extractCodeCandidates(documents: SourceDocument[], query: string): CodeCandidate[];
/**
 * Try candidates in relevance order until one passes every test.
 * Returns null when no candidate verifies.
 */
export declare function verifyCode(candidates: CodeCandidate[], tests: CodeTest[], runner?: CodeRunner): Promise<VerifiedCode | null>;
/**
 * Throw a clear error when a Bun-only feature runs on another runtime, such
 * as Node. Importing the library never needs Bun; only these calls do.
 */
export declare function requireBun(feature: string): void;
/**
 * Run candidate code in an isolated Bun subprocess: fresh temp directory as
 * the working directory, environment stripped to PATH/HOME/TMPDIR (no
 * inherited secrets), 10-second timeout, output captured. The harness
 * compares each test call's result against its expected value by JSON
 * equality.
 *
 * Honest limit: Bun has no runtime permission model, so this is process
 * isolation, not a security sandbox. Candidate code runs with the invoking
 * user's filesystem and network access. Only verify corpora you trust, or
 * use an OS-sandbox runner from `selectCodeRunner` (bubblewrap on Linux,
 * sandbox-exec on macOS). See DESIGN.md.
 */
export declare const bunSubprocessRunner: CodeRunner;
/** Where the harness lives for one run. Paths are real (symlinks resolved). */
export interface HarnessPaths {
    /** The run's temp directory: working directory, HOME and TMPDIR. */
    dir: string;
    /** The harness file inside `dir`. */
    file: string;
}
/**
 * Write the test harness into a fresh temp directory and run the command
 * that `command` builds for it, with a stripped environment and a 10-second
 * timeout. Every runner in this package goes through here, so they share the
 * same harness, environment and timeout; they differ only in the command
 * (bare Bun, or Bun wrapped in an OS sandbox).
 */
export declare function runHarness(candidate: CodeCandidate, tests: CodeTest[], command: (paths: HarnessPaths) => string[]): Promise<CodeRunResult>;
