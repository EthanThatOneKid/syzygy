import type { SourceDocument } from "./store.ts";
/**
 * The web lane: fetch caller-supplied URLs, extract their readable text, and
 * hand the pages back as documents for a temporary "web" store. Each
 * document's id is the page's URL, so every span copied from it cites the
 * URL and character offsets into `page.text`.
 *
 * There is no web search. Syzygy fetches only the URLs it is given, with the
 * standard `fetch`, so it runs on every runtime. Fetching is network access,
 * so it is limited: http and https only, no credentials, a size limit, a
 * timeout, a redirect limit, a content-type check, and (by default) no
 * private, loopback or link-local addresses.
 */
/** Why one URL was not fetched. */
export type WebErrorCode = "bad-url" | "scheme" | "credentials" | "blocked-address" | "unresolved" | "redirects" | "redirect-hidden" | "status" | "content-type" | "too-large" | "timeout" | "network";
/** How a page's host was checked against private addresses. */
export type AddressCheck = 
/** The host resolved, and every address it resolved to was public. */
"resolved"
/**
 * Only the host name was checked: an IP literal or `localhost`. The
 * runtime has no resolver (browsers, Workers), so a public name that
 * resolves to a private address is not caught.
 */
 | "hostname"
/** `blockPrivateAddresses` was false. */
 | "off";
export interface FetchPagesOptions {
    /** Most bytes read per response, after decompression. Default 2 MiB. */
    maxBytes?: number;
    /** Time limit per URL, redirects and body included. Default 10 000 ms. */
    timeoutMs?: number;
    /** Most redirects followed per URL. Default 5. */
    maxRedirects?: number;
    /** Most URLs per call; more throws. Default 10. */
    maxPages?: number;
    /**
     * Refuse URLs whose host is, or resolves to, a private, loopback,
     * link-local, multicast or reserved address. Default true. Every redirect
     * hop is checked too. Where the runtime cannot resolve names, only IP
     * literals and `localhost` are caught (see `AddressCheck`).
     */
    blockPrivateAddresses?: boolean;
    /**
     * Resolves a host name to IP addresses for the private-address check.
     * Default: `node:dns/promises` where the runtime has it. Pass one to check
     * names where it does not, such as a DNS-over-HTTPS client in a Worker.
     */
    lookup?: (hostname: string) => Promise<string[]>;
    /** The `fetch` to use. Default: the global one. */
    fetch?: typeof fetch;
}
/** One fetched page. `text.slice(start, end)` reproduces every cited quote. */
export interface WebPage {
    /** The URL as given, normalized by the URL parser. */
    url: string;
    /** Where the text came from after redirects. The document id. */
    finalUrl: string;
    status: number;
    /** The media type, such as `text/html`, without parameters. */
    contentType: string;
    /** The `<title>`, for HTML pages that have one. */
    title?: string;
    /** The extracted text, which spans' offsets point into. */
    text: string;
    /** Bytes read from the body. */
    bytes: number;
    redirects: number;
    addressCheck: AddressCheck;
}
export interface WebPageError {
    url: string;
    code: WebErrorCode;
    message: string;
}
export interface FetchPagesResult {
    /** Fetched pages, in the order given, one per distinct final URL. */
    pages: WebPage[];
    /** URLs that were not fetched, and why. */
    errors: WebPageError[];
    /** `{ id: finalUrl, text }` for each page: pass as `webDocuments`. */
    documents: SourceDocument[];
}
/**
 * Fetches each URL and extracts its text. Failures do not throw: each one is
 * reported in `errors`, so one bad URL does not lose the others. Throws only
 * when given more than `maxPages` URLs.
 */
export declare function fetchPages(urls: string[], options?: FetchPagesOptions): Promise<FetchPagesResult>;
/**
 * True for an IP address that is not publicly routable: unspecified,
 * loopback, private (RFC 1918, unique local), shared (CGNAT), link-local,
 * benchmarking, multicast, reserved and broadcast. IPv4 inside IPv6
 * (mapped, compatible, NAT64, 6to4) is checked as IPv4. Anything that does
 * not parse as an address counts as private.
 */
export declare function isPrivateAddress(address: string): boolean;
/**
 * Readable text from HTML, with no parser dependency. It drops comments,
 * `<head>`, scripts, styles, `<nav>`, forms' controls, SVG and similar,
 * keeps the rest of the text, and turns block elements into paragraph
 * breaks and `<br>` into line breaks. Whitespace collapses as HTML renders
 * it, except inside `<pre>`. Common named entities and all numeric ones are
 * decoded.
 *
 * Its limits: it does not apply CSS (hidden text stays), run scripts (pages
 * built by JavaScript come out empty), or detect boilerplate beyond `<nav>`
 * (headers, footers and sidebars stay). It does not repair misnested markup
 * the way a browser does; an unclosed `<nav>` drops text up to `</body>`.
 */
export declare function extractHtmlText(html: string): {
    text: string;
    title?: string;
};
