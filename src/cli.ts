import { readFile, readdir } from "node:fs/promises";
import {
  type CodeTest,
  Engine,
  evaluateMath,
  extractCodeCandidates,
  parseSynthSpec,
  type SourceDocument,
  Store,
  synthesize,
  verifyCode,
} from "../mod.ts";
import { createHandler } from "./server.ts";

const HELP = `syzygy — a zero-weights language engine

Usage:
  bun run start --prompt "The tide comes in" [--corpus DIR]
  bun run start --corpus DIR --save-index corpus.syz
  bun run start --index corpus.syz --prompt "The tide comes in"
  bun run start --math "2/3 + 5/7"
  bun run start --synth "[1,2,3] -> 14; [4,5] -> 41"
  bun run code --code "palindrome" --test "isPalindrome('racecar') => true"
  bun run serve [--port 8787] [--corpus DIR]

Generate options:
  --corpus DIR       Directory of .md/.txt/.ts/.js/.py documents
                     (default: examples/corpus)
  --save-index FILE  Save the corpus index to FILE (then run as usual)
  --index FILE       Load a saved index instead of reading --corpus
  --prompt TEXT      Prompt to continue from the corpus
  --context FILE     Extra document indexed as the copy-boosted context store
  --max-tokens N     Maximum tokens to emit (default 80)
  --temperature N    0 = greedy (default); above 0 samples spans
  --seed N           Sampling seed (default 1)
  --json             Print the full result, provenance included

Lanes:
  --math EXPR        Exact rational arithmetic, e.g. "2/3 + 5/7"
  --synth SPEC       "[1,2,3] -> 14; [4,5] -> 41" — verified program synthesis
  --code QUERY       Retrieve code candidates matching QUERY and verify them
  --test EXPR        "call => expected-json", repeatable, used with --code

Exit code 2 means the engine refused: the corpus does not cover the
prompt, no program fit the examples, or no code candidate passed.
`;

interface Args {
  corpus?: string;
  index?: string;
  saveIndex?: string;
  prompt?: string;
  context?: string;
  maxTokens?: number;
  temperature?: number;
  seed?: number;
  json: boolean;
  math?: string;
  synth?: string;
  code?: string;
  tests: string[];
  serve: boolean;
  port: number;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    json: false,
    tests: [],
    serve: false,
    port: 8787,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${flag} needs a value`);
      return next;
    };
    switch (flag) {
      case "--corpus":
        args.corpus = value();
        break;
      case "--index":
        args.index = value();
        break;
      case "--save-index":
        args.saveIndex = value();
        break;
      case "--prompt":
        args.prompt = value();
        break;
      case "--context":
        args.context = value();
        break;
      case "--max-tokens":
        args.maxTokens = Number(value());
        break;
      case "--temperature":
        args.temperature = Number(value());
        break;
      case "--seed":
        args.seed = Number(value());
        break;
      case "--json":
        args.json = true;
        break;
      case "--math":
        args.math = value();
        break;
      case "--synth":
        args.synth = value();
        break;
      case "--code":
        args.code = value();
        break;
      case "--test":
        args.tests.push(value());
        break;
      case "--serve":
        args.serve = true;
        break;
      case "--port":
        args.port = Number(value());
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`unknown flag: ${flag}\n\n${HELP}`);
    }
  }
  return args;
}

const CORPUS_EXTENSIONS = [".md", ".txt", ".ts", ".js", ".py"];

async function loadCorpus(dir: string): Promise<SourceDocument[]> {
  const documents: SourceDocument[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = `${current}/${entry.name}`;
      const id = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(path, id);
      } else if (
        entry.isFile() &&
        CORPUS_EXTENSIONS.some((ext) => entry.name.endsWith(ext))
      ) {
        documents.push({ id, text: await readFile(path, "utf8") });
      }
    }
  }
  await walk(dir, "");
  if (documents.length === 0) {
    throw new Error(`no corpus documents found under ${dir}`);
  }
  return documents;
}

function parseCodeTest(spec: string): CodeTest {
  const arrow = spec.lastIndexOf("=>");
  if (arrow === -1) {
    throw new Error(`--test must look like "call => expected-json": ${spec}`);
  }
  const call = spec.slice(0, arrow).trim();
  const expectedText = spec.slice(arrow + 2).trim();
  let expected: unknown;
  try {
    expected = JSON.parse(expectedText);
  } catch {
    throw new Error(`--test expected value must be JSON: ${expectedText}`);
  }
  return { call, expected };
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return 0;
  }

  if (args.math !== undefined) {
    const result = evaluateMath(args.math);
    console.log(
      args.json
        ? JSON.stringify(result, null, 2)
        : `${result.expression} = ${result.exact} (${result.decimal})`,
    );
    return 0;
  }

  if (args.synth !== undefined) {
    const result = synthesize(parseSynthSpec(args.synth));
    if (!result) {
      console.error("no program in the library fits every example");
      return 2;
    }
    console.log(
      args.json
        ? JSON.stringify(result, null, 2)
        : `${result.program}\n${result.code}\nverified against ${result.examplesChecked} examples`,
    );
    return 0;
  }

  if (args.index !== undefined && args.corpus !== undefined) {
    throw new Error("use --index or --corpus, not both");
  }
  const store =
    args.index !== undefined
      ? await Store.load(args.index)
      : new Store("corpus", await loadCorpus(args.corpus ?? "examples/corpus"));
  const engine = new Engine([store]);
  const documents = store.documents;
  if (args.saveIndex !== undefined) {
    await store.save(args.saveIndex);
    console.error(
      `saved ${store.tokenCount} tokens from ${documents.length} documents to ${args.saveIndex}`,
    );
    if (args.prompt === undefined && args.code === undefined && !args.serve) {
      return 0;
    }
  }

  if (args.code !== undefined) {
    if (args.tests.length === 0) {
      throw new Error("--code needs at least one --test");
    }
    const tests = args.tests.map(parseCodeTest);
    const candidates = extractCodeCandidates(documents, args.code);
    const verified = await verifyCode(candidates, tests);
    if (!verified) {
      console.error(
        `no candidate passed every test (${candidates.length} tried)`,
      );
      return 2;
    }
    if (args.json) {
      console.log(JSON.stringify(verified, null, 2));
    } else {
      console.log(verified.candidate.code);
      console.log(
        `\n✓ ${verified.testsPassed} tests passed in the isolated subprocess` +
          ` (${verified.rejected} candidate${
            verified.rejected === 1 ? "" : "s"
          } rejected first)` +
          `\nsource: ${verified.candidate.source.document}` +
          ` chars ${verified.candidate.source.start}-${verified.candidate.source.end}`,
      );
    }
    return 0;
  }

  if (args.serve) {
    console.log(
      `syzygy serving ${engine.tokenCount} tokens on http://localhost:${args.port}`,
    );
    Bun.serve({ port: args.port, fetch: createHandler(engine) });
    await new Promise(() => {});
    return 0;
  }

  if (args.prompt === undefined) {
    console.log(HELP);
    return 1;
  }

  const contextDocuments = args.context
    ? [
        {
          id: args.context.split("/").pop() ?? "context",
          text: await readFile(args.context, "utf8"),
        },
      ]
    : undefined;
  const result = engine.generate(args.prompt, {
    contextDocuments,
    maxTokens: args.maxTokens,
    temperature: args.temperature,
    seed: args.seed,
  });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.refused) {
    console.error(
      "refused: the corpus does not cover this prompt, and syzygy does not invent text",
    );
  } else {
    console.log(result.text);
    console.log("\nSources:");
    result.spans.forEach((span, i) => {
      console.log(
        `  ${i + 1}. ${span.source.store}:${span.source.document}` +
          ` chars ${span.source.start}-${span.source.end}` +
          ` (matched ${span.matchLength} context tokens,` +
          ` score ${span.score.toFixed(2)})`,
      );
    });
  }
  return result.refused ? 2 : 0;
}

if (import.meta.main) {
  try {
    process.exit(await main());
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
