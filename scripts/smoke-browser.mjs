// Browser smoke test. Bundles smoke-web.mjs for the browser with esbuild,
// serves it, and runs it in each Playwright browser named on the command
// line. Fails if the bundle needs any Node built-in.
//
//   node smoke-browser.mjs chromium firefox webkit
import { createServer } from "node:http";
import { build } from "esbuild";
import * as playwright from "playwright";

const names = process.argv.slice(2);
if (names.length === 0) throw new Error("name at least one browser");

// platform "browser" makes esbuild fail on any node: import it can see; the
// metafile check also catches anything left external.
const bundle = await build({
  stdin: {
    contents: `import { smoke } from "./smoke-web.mjs";
smoke().then(
  (result) => { globalThis.smokeResult = { ok: true, ...result }; },
  (error) => { globalThis.smokeResult = { ok: false, error: String(error?.stack ?? error) }; },
);`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  metafile: true,
  logLevel: "warning",
});
const external = Object.values(bundle.metafile.inputs)
  .flatMap((input) => input.imports)
  .filter((i) => i.external)
  .map((i) => i.path);
if (external.length > 0) {
  throw new Error(`bundle leaves imports unresolved: ${external.join(", ")}`);
}
const script = bundle.outputFiles[0].text;

const server = createServer((request, response) => {
  if (request.url === "/smoke.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(script);
  } else {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      '<!doctype html><script type="module" src="/smoke.js"></script>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

let failed = false;
try {
  for (const name of names) {
    const browser = await playwright[name].launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.goto(url);
      await page.waitForFunction(() => globalThis.smokeResult, null, {
        timeout: 30_000,
      });
      const result = await page.evaluate(() => globalThis.smokeResult);
      if (!result.ok || errors.length > 0) {
        failed = true;
        console.error(`FAIL (${name}):`, result.error ?? "", errors.join("\n"));
      } else {
        console.log(
          `ok (${name}): ${JSON.stringify(result.generateText)} with ${result.citedSpans} cited span(s); ` +
            `first quotes ${result.document}: ${JSON.stringify(result.quote)}`,
        );
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
if (failed) process.exit(1);
