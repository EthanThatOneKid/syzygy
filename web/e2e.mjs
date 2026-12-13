// End-to-end test of the built web UI (web/dist) in Playwright browsers.
// Generates from the bundled example corpus, picks spans by mouse and
// keyboard, and checks that the source highlight is exactly the cited
// characters of the corpus file. Also checks a refusal.
//
//   bun run ui:build
//   node web/e2e.mjs [chromium firefox webkit]
//
// Set SCREENSHOTS=<dir> to save screenshots there.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";

const names = process.argv.slice(2);
if (names.length === 0) names.push("chromium");
const root = fileURLToPath(new URL(".", import.meta.url));
const dist = join(root, "dist");
const corpusDir = join(root, "..", "examples", "corpus");
const shots = process.env.SCREENSHOTS;

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
};
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://x").pathname;
  const file = path === "/" ? "index.html" : path.slice(1);
  try {
    const body = await readFile(join(dist, file));
    response.writeHead(200, {
      "content-type": types[extname(file)] ?? "application/octet-stream",
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// The highlight must be the cited characters of the cited document, at the
// cited offset, and equal the span's text up to whitespace.
async function checkSelected(page, index, context) {
  const cite = await page
    .locator("#cite")
    .evaluate((el) => ({ ...el.dataset }));
  const start = Number(cite.start);
  const end = Number(cite.end);
  assert(
    cite.store === (context ? "context" : "corpus"),
    `span ${index} cites store ${cite.store}`,
  );
  const text =
    context ?? (await readFile(join(corpusDir, cite.document), "utf8"));
  const quote = text.slice(start, end);
  const highlight = await page.locator("#source-highlight").textContent();
  assert(
    highlight === quote,
    `highlight ${JSON.stringify(highlight)} is not ${cite.document} chars ${start}-${end}`,
  );
  const before = await page
    .locator("#source")
    .evaluate((pre) =>
      pre.firstChild?.nodeType === Node.TEXT_NODE
        ? pre.firstChild.textContent.length
        : 0,
    );
  assert(before === start, `highlight starts at ${before}, cited ${start}`);
  const span = page.locator("#output mark.span").nth(index);
  assert(
    (await span.getAttribute("aria-pressed")) === "true",
    `span ${index} is not selected`,
  );
  const spanText = await span.textContent();
  assert(
    spanText === quote.replace(/\s+/g, " ").trim(),
    `span ${JSON.stringify(spanText)} does not match its quote`,
  );
  const visible = await page.locator("#source-highlight").evaluate((mark) => {
    const box = mark.getBoundingClientRect();
    const pane = mark.parentElement.getBoundingClientRect();
    return box.top >= pane.top - 1 && box.top < pane.bottom;
  });
  assert(visible, "highlight was not scrolled into view");
  return `${cite.document} ${start}-${end}`;
}

let failed = false;
try {
  for (const name of names) {
    const browser = await playwright[name].launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 720 },
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.goto(url);
      await page.waitForSelector("body[data-ready]");

      await page.fill("#prompt", "The tide comes in over");
      await page.click("#generate");
      const spans = page.locator("#output mark.span");
      await spans.first().waitFor();
      const count = await spans.count();
      assert(count >= 2, `expected at least 2 spans, got ${count}`);

      await spans.nth(1).click();
      const clicked = await checkSelected(page, 1);
      if (shots)
        await page.screenshot({
          path: join(shots, `${name}-span.png`),
          fullPage: true,
        });

      // Keyboard: arrows move between spans, and focus shows the source.
      await page.keyboard.press("ArrowRight");
      const keyed = await checkSelected(page, 2 < count ? 2 : 1);
      const focused = await page.evaluate(
        () => document.activeElement?.dataset.index,
      );
      assert(
        focused === String(2 < count ? 2 : 1),
        `focus did not follow the arrow key (${focused})`,
      );
      await page.keyboard.press("Home");
      await checkSelected(page, 0);
      if (shots)
        await page.screenshot({
          path: join(shots, `${name}-keyboard.png`),
          fullPage: true,
        });

      // Context documents are the copy lane: their spans cite "context".
      const context =
        "Ferry log. The ferry to the island leaves at noon and returns before the fog rolls in.";
      await page.click("#context-box summary");
      await page.fill("#context", context);
      await page.fill("#prompt", "The ferry to the island");
      await page.click("#generate");
      await spans.first().waitFor();
      await checkSelected(page, 0, context);
      assert(
        await spans
          .first()
          .evaluate((el) => el.classList.contains("from-context")),
        "context span not marked",
      );
      if (shots)
        await page.screenshot({
          path: join(shots, `${name}-context.png`),
          fullPage: true,
        });
      await page.fill("#context", "");

      // A prompt the corpus does not cover is refused, not invented.
      await page.fill("#prompt", "Quantum chromodynamics predicts");
      await page.click("#generate");
      const status = await page.locator("#status").textContent();
      assert(
        /^Refused/.test(status),
        `expected a refusal, got ${JSON.stringify(status)}`,
      );
      assert((await spans.count()) === 0, "a refusal showed spans");
      if (shots)
        await page.screenshot({
          path: join(shots, `${name}-refused.png`),
          fullPage: true,
        });

      assert(errors.length === 0, errors.join("\n"));
      console.log(
        `ok (${name}): ${count} spans; clicked ${clicked}; arrow ${keyed}; context span; refusal shown`,
      );
    } catch (error) {
      failed = true;
      console.error(`FAIL (${name}):`, error?.stack ?? error);
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
if (failed) process.exit(1);
