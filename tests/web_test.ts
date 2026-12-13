import { afterAll, beforeAll, test } from "bun:test";
import {
  createHandler,
  Engine,
  extractHtmlText,
  fetchPages,
  type FetchPagesOptions,
  isPrivateAddress,
} from "../mod.ts";
import { assert, assertEquals } from "./assert.ts";

// A local fixture server, so the tests never touch the internet.
const PAGE = `<!doctype html>
<html><head><title>Tide notes &amp; more</title>
<style>p { color: red }</style><script>var x = "<p>not text</p>";</script>
</head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<h1>The tide</h1>
<p>The harbor   tide comes in over
the dark rocks &mdash; and lifts the boats.</p>
<!-- a comment <p>hidden</p> -->
<p>The marsh grass bends<br>when the channels fill.</p>
</body></html>`;

let server: { port: number; stop(force?: boolean): void };
let base = "";
const seenHeaders: Record<string, string>[] = [];

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      const html = (body: string, headers: Record<string, string> = {}) =>
        new Response(body, {
          headers: { "content-type": "text/html; charset=utf-8", ...headers },
        });
      switch (path) {
        case "/page.html":
          return html(PAGE, { "set-cookie": "session=secret" });
        case "/plain.txt":
          return new Response("Plain words, kept exactly.\r\nLine two.", {
            headers: { "content-type": "text/plain" },
          });
        case "/redirect":
          return new Response(null, {
            status: 302,
            headers: { location: "/page.html#frag" },
          });
        case "/loop":
          return new Response(null, {
            status: 301,
            headers: { location: "/loop" },
          });
        case "/to-file":
          return new Response(null, {
            status: 302,
            headers: { location: "file:///etc/passwd" },
          });
        case "/big":
          return html("<p>" + "a".repeat(4096) + "</p>");
        case "/stream": {
          // No content-length: the limit must hold while reading.
          const chunk = new TextEncoder().encode("<p>" + "b".repeat(1000));
          let sent = 0;
          return new Response(
            new ReadableStream({
              pull(controller) {
                if (sent++ >= 50) controller.close();
                else controller.enqueue(chunk);
              },
            }),
            { headers: { "content-type": "text/html" } },
          );
        }
        case "/json":
          return Response.json({ not: "text" });
        case "/slow":
          await new Promise((resolve) => setTimeout(resolve, 2000));
          return html("<p>too late</p>");
        case "/echo":
          seenHeaders.push(Object.fromEntries(request.headers.entries()));
          return new Response("echo", {
            headers: { "content-type": "text/plain" },
          });
        case "/missing":
          return new Response("gone", { status: 404 });
        default:
          return new Response("not found", { status: 404 });
      }
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server.stop(true));

// The fixture server is on loopback, which is blocked by default.
const LOCAL: FetchPagesOptions = { blockPrivateAddresses: false };

test("web lane fetches a page and cites its URL", async () => {
  const { pages, errors, documents } = await fetchPages(
    [`${base}/page.html`],
    LOCAL,
  );
  assertEquals(errors, []);
  assertEquals(pages.length, 1);
  const page = pages[0];
  assertEquals(page.title, "Tide notes & more");
  assertEquals(page.contentType, "text/html");
  assertEquals(page.addressCheck, "off");
  assertEquals(
    page.text,
    "The tide\n\nThe harbor tide comes in over the dark rocks — and lifts the boats.\n\nThe marsh grass bends\nwhen the channels fill.",
  );
  assertEquals(documents, [{ id: `${base}/page.html`, text: page.text }]);

  const engine = Engine.fromDocuments([{ id: "a.md", text: "Unrelated." }]);
  const result = engine.generate("The harbor tide", {
    webDocuments: documents,
    maxTokens: 12,
  });
  assert(!result.refused, "expected a continuation from the page");
  for (const span of result.spans) {
    assertEquals(span.source.store, "web");
    assertEquals(span.source.document, `${base}/page.html`);
    assertEquals(
      page.text.slice(span.source.start, span.source.end),
      span.quote,
    );
    assertEquals(span.heads.copy, 1);
  }
  assert(result.text.startsWith("comes in over the dark rocks"));
});

test("web lane keeps text/plain exactly", async () => {
  const { pages } = await fetchPages([`${base}/plain.txt`], LOCAL);
  assertEquals(pages[0].text, "Plain words, kept exactly.\r\nLine two.");
  assertEquals(pages[0].title, undefined);
});

test("web lane follows redirects and cites the final URL", async () => {
  const { pages } = await fetchPages([`${base}/redirect`], LOCAL);
  assertEquals(pages[0].url, `${base}/redirect`);
  assertEquals(pages[0].finalUrl, `${base}/page.html`);
  assertEquals(pages[0].redirects, 1);
});

test("web lane limits redirects and refuses redirects to other schemes", async () => {
  const { errors } = await fetchPages([`${base}/loop`, `${base}/to-file`], {
    ...LOCAL,
    maxRedirects: 3,
  });
  assertEquals(
    errors.map((e) => e.code),
    ["redirects", "scheme"],
  );
});

test("web lane enforces the size limit", async () => {
  const { errors } = await fetchPages([`${base}/big`, `${base}/stream`], {
    ...LOCAL,
    maxBytes: 2048,
  });
  assertEquals(
    errors.map((e) => e.code),
    ["too-large", "too-large"],
  );
});

test("web lane refuses other content types and error statuses", async () => {
  const { pages, errors } = await fetchPages(
    [`${base}/json`, `${base}/missing`],
    LOCAL,
  );
  assertEquals(pages, []);
  assertEquals(
    errors.map((e) => e.code),
    ["content-type", "status"],
  );
});

test("web lane times out", async () => {
  const started = Date.now();
  const { errors } = await fetchPages([`${base}/slow`], {
    ...LOCAL,
    timeoutMs: 200,
  });
  assertEquals(errors[0]?.code, "timeout");
  assert(Date.now() - started < 1500, "timeout did not cut the request");
});

test("web lane refuses bad schemes, credentials and too many URLs", async () => {
  const { errors } = await fetchPages(
    [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not a url",
      `http://user:pass@127.0.0.1:${server.port}/echo`,
    ],
    LOCAL,
  );
  assertEquals(
    errors.map((e) => e.code),
    ["scheme", "scheme", "bad-url", "credentials"],
  );
  let threw = false;
  try {
    await fetchPages(["a", "b", "c"], { maxPages: 2 });
  } catch {
    threw = true;
  }
  assert(threw, "expected more than maxPages URLs to throw");
});

test("web lane sends no cookies or credentials", async () => {
  await fetchPages([`${base}/page.html`], LOCAL); // sets a cookie
  await fetchPages([`${base}/echo`], LOCAL);
  const headers = seenHeaders[seenHeaders.length - 1];
  assertEquals(headers.cookie, undefined);
  assertEquals(headers.authorization, undefined);
});

test("web lane blocks private addresses by default", async () => {
  const { pages, errors } = await fetchPages([
    `${base}/page.html`,
    `http://localhost:${server.port}/page.html`,
    "http://[::1]/",
    "http://10.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
  ]);
  assertEquals(pages, []);
  assertEquals(
    errors.map((e) => e.code),
    Array(5).fill("blocked-address"),
  );
});

test("web lane checks resolved addresses and every redirect hop", async () => {
  // A fake network: public.test is public and redirects to a private
  // address; rebind.test resolves to a private one.
  const lookup = async (host: string) =>
    host === "public.test" ? ["93.184.216.34"] : ["192.168.1.5"];
  const requested: string[] = [];
  const fakeFetch = (async (url: string) => {
    requested.push(url);
    return new Response(null, {
      status: 302,
      headers: { location: "http://10.1.2.3/admin" },
    });
  }) as unknown as typeof fetch;
  const { errors } = await fetchPages(
    ["http://public.test/", "http://rebind.test/"],
    { lookup, fetch: fakeFetch },
  );
  assertEquals(
    errors.map((e) => e.code),
    ["blocked-address", "blocked-address"],
  );
  assertEquals(requested, ["http://public.test/"]);
});

test("isPrivateAddress covers IPv4, IPv6 and embedded IPv4", () => {
  for (const address of [
    "127.0.0.1",
    "10.2.3.4",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "2002:c0a8:101::1",
    "fe80::1%eth0",
    "nonsense",
  ]) {
    assert(isPrivateAddress(address), `${address} should be private`);
  }
  for (const address of [
    "93.184.216.34",
    "8.8.8.8",
    "172.32.0.1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
    "2a00:1450:4001:80b::200e",
  ]) {
    assert(!isPrivateAddress(address), `${address} should be public`);
  }
});

test("extractHtmlText drops non-content and keeps paragraphs", () => {
  const { text } = extractHtmlText(
    `<div>One <b>two</b></div><svg><text>no</text></svg>` +
      `<pre>  a\n    b</pre><ul><li>x</li><li>y &#169; &#x41; &bogus;</li></ul>` +
      `<p title="a > b">kept</p><template><p>no</p></template>3 < 4`,
  );
  assertEquals(
    text,
    "One two\n\n  a\n    b\n\nx\n\ny © A &bogus;\n\nkept\n\n3 < 4",
  );
});

test("extractHtmlText stays linear on hostile markup", () => {
  const started = Date.now();
  extractHtmlText('<a "'.repeat(200_000));
  extractHtmlText("<".repeat(200_000) + "&#".repeat(200_000));
  assert(Date.now() - started < 2000, "extraction took too long");
});

test("HTTP API fetches urls only when the web lane is on", async () => {
  const engine = Engine.fromDocuments([
    { id: "notes.md", text: "Unrelated notes." },
  ]);
  const request = (urls: unknown) =>
    new Request("http://x/generate", {
      method: "POST",
      body: JSON.stringify({ prompt: "The harbor tide", urls, maxTokens: 8 }),
    });

  const off = await createHandler(engine)(request([`${base}/page.html`]));
  assertEquals(off.status, 403);

  const blocked = await createHandler(engine, { web: true })(
    request([`${base}/page.html`]),
  );
  assertEquals(blocked.status, 502);
  const blockedBody = await blocked.json();
  assertEquals(blockedBody.errors[0].code, "blocked-address");

  const bad = await createHandler(engine, { web: true })(request("x"));
  assertEquals(bad.status, 400);

  const on = await createHandler(engine, { web: LOCAL })(
    request([`${base}/page.html`]),
  );
  assertEquals(on.status, 200);
  const body = await on.json();
  const page = body.web.pages[0];
  assertEquals(body.spans[0].source.document, `${base}/page.html`);
  for (const span of body.spans) {
    assertEquals(
      page.text.slice(span.source.start, span.source.end),
      span.quote,
    );
  }
});
