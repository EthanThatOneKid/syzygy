import { afterAll, beforeAll, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  bunSubprocessRunner,
  type CodeCandidate,
  type CodeRunner,
  selectCodeRunner,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./assert.ts";

// The sandbox tests run only where an OS sandbox works (bubblewrap on Linux,
// sandbox-exec on macOS). Elsewhere they skip, and the reason is printed.
const selected = selectCodeRunner();
const skip = !selected.sandboxed;
const label = skip ? ` (skipped: ${selected.reason})` : ` [${selected.kind}]`;
if (skip) console.warn(`OS sandbox tests skipped: ${selected.reason}`);

let server: ReturnType<typeof Bun.serve>;
let url: string;
let outside: string;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("pong"),
  });
  url = `http://127.0.0.1:${server.port}/`;
  outside = mkdtempSync(join(tmpdir(), "syzygy-outside-"));
});

afterAll(() => {
  server.stop(true);
  rmSync(outside, { recursive: true, force: true });
});

function candidate(code: string): CodeCandidate {
  return {
    code,
    language: "javascript",
    source: { document: "test", start: 0, end: 0 },
    relevance: 1,
  };
}

const REACH = candidate(
  "async function reach(url) {\n" +
    "  try { return await (await fetch(url)).text(); } catch { return 'blocked'; }\n" +
    "}",
);

const WRITE = candidate(
  "function tryWrite(path) {\n" +
    "  try { require('node:fs').writeFileSync(path, 'escaped'); return 'wrote'; }\n" +
    "  catch { return 'blocked'; }\n" +
    "}",
);

const LIST = candidate(
  "function tryList(path) {\n" +
    "  try { require('node:fs').readdirSync(path); return 'read'; } catch { return 'blocked'; }\n" +
    "}",
);

async function run(
  runner: CodeRunner,
  code: CodeCandidate,
  call: string,
  expected: unknown,
) {
  return await runner(code, [{ call, expected }]);
}

test("selectCodeRunner reports what it picked", () => {
  assert(selected.reason.length > 0);
  if (selected.sandboxed) {
    assert(selected.kind === "bubblewrap" || selected.kind === "sandbox-exec");
    assertEquals(
      selectCodeRunner({ requireSandbox: true }).kind,
      selected.kind,
    );
  } else {
    assertEquals(selected.kind, "process");
    assert(selected.runner === bunSubprocessRunner);
    assertThrows(() => selectCodeRunner({ requireSandbox: true }));
  }
  if (process.platform === "win32") assertEquals(selected.kind, "process");
});

// Controls: without a sandbox the same probes succeed, so a "blocked" result
// below comes from the sandbox, not from a broken probe.
test("process isolation does not block network or outside writes", async () => {
  const reached = await run(
    bunSubprocessRunner,
    REACH,
    `reach(${JSON.stringify(url)})`,
    "pong",
  );
  assert(reached.passed, reached.output);
  const target = join(outside, "control.txt");
  const wrote = await run(
    bunSubprocessRunner,
    WRITE,
    `tryWrite(${JSON.stringify(target)})`,
    "wrote",
  );
  assert(wrote.passed, wrote.output);
  assert(existsSync(target));
}, 20_000);

test.skipIf(skip)(
  `sandbox runs ordinary candidates${label}`,
  async () => {
    const result = await run(
      selected.runner,
      candidate(
        "function isPalindrome(s) { return s === [...s].reverse().join(''); }",
      ),
      "isPalindrome('racecar')",
      true,
    );
    assert(result.passed, result.output);
  },
  20_000,
);

test.skipIf(skip)(
  `sandbox blocks network${label}`,
  async () => {
    const result = await run(
      selected.runner,
      REACH,
      `reach(${JSON.stringify(url)})`,
      "blocked",
    );
    assert(result.passed, result.output);
  },
  20_000,
);

test.skipIf(skip)(
  `sandbox blocks writes outside its temp dir${label}`,
  async () => {
    const target = join(outside, "escaped.txt");
    const result = await run(
      selected.runner,
      WRITE,
      `tryWrite(${JSON.stringify(target)})`,
      "blocked",
    );
    assert(result.passed, result.output);
    assert(!existsSync(target), "the sandboxed write reached the host");
  },
  20_000,
);

test.skipIf(selected.kind !== "bubblewrap")(
  `bubblewrap hides $HOME${selected.kind === "bubblewrap" ? label : " (skipped: bubblewrap not in use)"}`,
  async () => {
    const result = await run(
      selected.runner,
      LIST,
      `tryList(${JSON.stringify(homedir())})`,
      "blocked",
    );
    assert(result.passed, result.output);
  },
  20_000,
);
