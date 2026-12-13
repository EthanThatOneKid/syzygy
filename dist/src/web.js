import { nodeDnsPromises } from "./builtins.js";
const DEFAULTS = {
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 10_000,
    maxRedirects: 5,
    maxPages: 10,
};
const ACCEPTED_TYPES = new Set([
    "text/html",
    "application/xhtml+xml",
    "text/plain",
]);
class WebError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
/**
 * Fetches each URL and extracts its text. Failures do not throw: each one is
 * reported in `errors`, so one bad URL does not lose the others. Throws only
 * when given more than `maxPages` URLs.
 */
export async function fetchPages(urls, options = {}) {
    const maxPages = options.maxPages ?? DEFAULTS.maxPages;
    if (urls.length > maxPages) {
        throw new Error(`too many URLs: ${urls.length} (maxPages is ${maxPages})`);
    }
    const settled = await Promise.all(urls.map((url) => fetchPage(url, options).then((page) => ({ page }), (error) => ({
        error: {
            url,
            code: error instanceof WebError ? error.code : "network",
            message: error instanceof Error ? error.message : String(error),
        },
    }))));
    const pages = [];
    const errors = [];
    const seen = new Set();
    for (const entry of settled) {
        if ("error" in entry) {
            errors.push(entry.error);
        }
        else if (!seen.has(entry.page.finalUrl)) {
            seen.add(entry.page.finalUrl);
            pages.push(entry.page);
        }
    }
    return {
        pages,
        errors,
        documents: pages.map((page) => ({ id: page.finalUrl, text: page.text })),
    };
}
/** Fetches one URL. Throws a `WebError` when it cannot. */
async function fetchPage(input, options) {
    const maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
    const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
    const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
    const block = options.blockPrivateAddresses ?? true;
    const doFetch = options.fetch ?? globalThis.fetch;
    const start = parseUrl(input);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        let url = start;
        let addressCheck = block ? "resolved" : "off";
        for (let redirects = 0;; redirects++) {
            if (block) {
                const check = await checkAddress(url, options.lookup);
                if (check === "hostname")
                    addressCheck = "hostname";
            }
            const response = await doFetch(url.href, requestInit(controller.signal));
            if (response.type === "opaqueredirect") {
                throw new WebError("redirect-hidden", `${url.href} redirects, and this runtime hides the target, so it cannot be checked; fetch the final URL directly`);
            }
            const location = response.headers.get("location");
            if (isRedirect(response.status) && location !== null) {
                await response.body?.cancel();
                if (redirects >= maxRedirects) {
                    throw new WebError("redirects", `more than ${maxRedirects} redirects from ${start.href}`);
                }
                url = parseUrl(new URL(location, url).href);
                continue;
            }
            if (!response.ok) {
                await response.body?.cancel();
                throw new WebError("status", `${url.href} returned ${response.status}`);
            }
            const header = response.headers.get("content-type") ?? "";
            const contentType = header.split(";")[0].trim().toLowerCase();
            if (!ACCEPTED_TYPES.has(contentType)) {
                await response.body?.cancel();
                throw new WebError("content-type", `${url.href} is ${contentType || "of no stated type"}; the web lane reads text/html and text/plain`);
            }
            const declared = Number(response.headers.get("content-length"));
            if (Number.isFinite(declared) && declared > maxBytes) {
                await response.body?.cancel();
                throw tooLarge(url, maxBytes);
            }
            const body = await readLimited(response, maxBytes, url);
            const decoded = decode(body, header, contentType);
            const extracted = contentType === "text/plain"
                ? { text: decoded }
                : extractHtmlText(decoded);
            return {
                url: start.href,
                finalUrl: url.href,
                status: response.status,
                contentType,
                ...(extracted.title ? { title: extracted.title } : {}),
                text: extracted.text,
                bytes: body.byteLength,
                redirects,
                addressCheck,
            };
        }
    }
    catch (error) {
        if (controller.signal.aborted) {
            throw new WebError("timeout", `${start.href} took longer than ${timeoutMs} ms`);
        }
        if (error instanceof WebError)
            throw error;
        throw new WebError("network", `${start.href}: ${error instanceof Error ? error.message : String(error)}`);
    }
    finally {
        clearTimeout(timer);
    }
}
function parseUrl(input) {
    let url;
    try {
        url = new URL(input);
    }
    catch {
        throw new WebError("bad-url", `not a URL: ${input}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new WebError("scheme", `${url.protocol} URLs are refused; the web lane fetches http and https only`);
    }
    if (url.username !== "" || url.password !== "") {
        throw new WebError("credentials", "URLs with a user name or password are refused; the web lane sends no credentials");
    }
    url.hash = "";
    return url;
}
function isRedirect(status) {
    return (status === 301 ||
        status === 302 ||
        status === 303 ||
        status === 307 ||
        status === 308);
}
function tooLarge(url, maxBytes) {
    return new WebError("too-large", `${url.href} is larger than ${maxBytes} bytes`);
}
let initFields;
/**
 * A plain GET: no cookies, no credentials, no referrer, redirects handled
 * here. `credentials` and `referrerPolicy` matter only in browsers; some
 * runtimes (Cloudflare Workers) reject the fields, so they are set only
 * where `Request` accepts them.
 */
function requestInit(signal) {
    initFields ??= {
        credentials: accepts({ credentials: "omit" }),
        referrerPolicy: accepts({ referrerPolicy: "no-referrer" }),
    };
    const init = {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { accept: "text/html, application/xhtml+xml, text/plain;q=0.9" },
    };
    if (initFields.credentials)
        init.credentials = "omit";
    if (initFields.referrerPolicy)
        init.referrerPolicy = "no-referrer";
    return init;
}
function accepts(init) {
    try {
        new Request("http://127.0.0.1/", init);
        return true;
    }
    catch {
        return false;
    }
}
async function readLimited(response, maxBytes, url) {
    if (response.body === null)
        return new Uint8Array(0);
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            throw tooLarge(url, maxBytes);
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}
/**
 * Decodes with the header's charset, else a `<meta charset>` in the first
 * 1024 bytes of HTML, else UTF-8. An unknown label falls back to UTF-8.
 */
function decode(bytes, header, type) {
    let label = /charset\s*=\s*["']?([^"';\s]+)/i.exec(header)?.[1];
    if (label === undefined && type !== "text/plain") {
        const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
        label = /<meta[^>]+charset\s*=\s*["']?([^"';\s/>]+)/i.exec(head)?.[1];
    }
    try {
        return new TextDecoder(label ?? "utf-8").decode(bytes);
    }
    catch {
        return new TextDecoder("utf-8").decode(bytes);
    }
}
// --- Private-address check -------------------------------------------------
/**
 * Throws when `url`'s host is private. Returns how it was checked:
 * "resolved" when the name was resolved (or is an IP literal), "hostname"
 * when the runtime has no resolver.
 */
async function checkAddress(url, lookup) {
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const blocked = () => new WebError("blocked-address", `${url.host} is a private, loopback or link-local address; pass blockPrivateAddresses: false to allow it`);
    if (host === "localhost" || host.endsWith(".localhost"))
        throw blocked();
    const literal = host.startsWith("[") ? host.slice(1, -1) : host;
    if (parseIPv4(literal) || parseIPv6(literal)) {
        if (isPrivateAddress(literal))
            throw blocked();
        return "resolved";
    }
    const resolve = lookup ?? defaultLookup();
    if (resolve === undefined)
        return "hostname";
    let addresses;
    try {
        addresses = await resolve(host);
    }
    catch (error) {
        throw new WebError("unresolved", `could not resolve ${host}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (addresses.length === 0) {
        throw new WebError("unresolved", `${host} resolved to no address`);
    }
    if (addresses.some(isPrivateAddress))
        throw blocked();
    return "resolved";
}
function defaultLookup() {
    const dns = nodeDnsPromises();
    if (typeof dns?.lookup !== "function")
        return undefined;
    return async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
}
/**
 * True for an IP address that is not publicly routable: unspecified,
 * loopback, private (RFC 1918, unique local), shared (CGNAT), link-local,
 * benchmarking, multicast, reserved and broadcast. IPv4 inside IPv6
 * (mapped, compatible, NAT64, 6to4) is checked as IPv4. Anything that does
 * not parse as an address counts as private.
 */
export function isPrivateAddress(address) {
    const v4 = parseIPv4(address);
    if (v4)
        return isPrivateIPv4(v4);
    const v6 = parseIPv6(address);
    if (!v6)
        return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = v6;
    const embedded = (hi, lo) => isPrivateIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
    const zeroTo = (n) => v6.slice(0, n).every((g) => g === 0);
    if (zeroTo(7) && (g7 === 0 || g7 === 1))
        return true; // :: and ::1
    if (zeroTo(5) && g5 === 0xffff)
        return embedded(g6, g7); // ::ffff:a.b.c.d
    if (zeroTo(6))
        return embedded(g6, g7); // ::a.b.c.d
    if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0) {
        return g5 === 0 ? embedded(g6, g7) : true; // NAT64
    }
    if (g0 === 0x2002)
        return embedded(g1, g2); // 6to4
    if ((g0 & 0xfe00) === 0xfc00)
        return true; // fc00::/7 unique local
    if ((g0 & 0xffc0) === 0xfe80)
        return true; // fe80::/10 link-local
    if ((g0 & 0xffc0) === 0xfec0)
        return true; // fec0::/10 site-local
    if ((g0 & 0xff00) === 0xff00)
        return true; // ff00::/8 multicast
    if (g0 === 0x2001 && g1 === 0xdb8)
        return true; // documentation
    return false;
}
function isPrivateIPv4([a, b, c]) {
    return (a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 0 && c === 0) ||
        (a === 192 && b === 0 && c === 2) ||
        (a === 192 && b === 168) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113) ||
        a >= 224);
}
function parseIPv4(text) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
    if (!match)
        return undefined;
    const parts = match.slice(1).map(Number);
    return parts.every((part) => part <= 255) ? parts : undefined;
}
function parseIPv6(text) {
    let rest = text.split("%")[0];
    if (!rest.includes(":"))
        return undefined;
    const tail = [];
    const lastColon = rest.lastIndexOf(":");
    const v4 = parseIPv4(rest.slice(lastColon + 1));
    if (v4) {
        tail.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
        const prefix = rest.slice(0, lastColon + 1);
        rest = prefix.endsWith("::") ? prefix : prefix.slice(0, -1);
    }
    const halves = rest.split("::");
    if (halves.length > 2)
        return undefined;
    const parse = (part) => part === "" ? [] : part.split(":").map((g) => parseHextet(g));
    const head = parse(halves[0]);
    const back = halves.length === 2 ? parse(halves[1]) : [];
    const explicit = head.length + back.length + tail.length;
    if ([...head, ...back].some((g) => g === undefined))
        return undefined;
    if (halves.length === 1 ? explicit !== 8 : explicit > 7)
        return undefined;
    return [
        ...head,
        ...new Array(8 - explicit).fill(0),
        ...back,
        ...tail,
    ];
}
function parseHextet(group) {
    return /^[0-9a-f]{1,4}$/i.test(group) ? parseInt(group, 16) : undefined;
}
// --- Text extraction -------------------------------------------------------
/** Elements whose content is not markup: skipped up to their end tag. */
const RAW_TEXT = new Set([
    "script",
    "style",
    "textarea",
    "title",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "noscript",
    "plaintext",
]);
/** Elements dropped with everything inside them. */
const SKIPPED = new Set([
    "head",
    "nav",
    "template",
    "svg",
    "math",
    "object",
    "select",
    "button",
]);
/** Elements that end a paragraph. */
const BLOCKS = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "caption",
    "dd",
    "details",
    "dialog",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "html",
    "li",
    "main",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "ul",
]);
/** Elements that end a line. */
const LINES = new Set(["br", "tr", "option", "legend"]);
/** Elements that separate words. */
const CELLS = new Set(["td", "th", "img", "input"]);
const PRE = new Set(["pre", "listing"]);
const ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ensp: " ",
    emsp: " ",
    thinsp: " ",
    shy: "",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    lsquo: "‘",
    rsquo: "’",
    sbquo: "‚",
    ldquo: "“",
    rdquo: "”",
    bdquo: "„",
    laquo: "«",
    raquo: "»",
    bull: "•",
    middot: "·",
    copy: "©",
    reg: "®",
    trade: "™",
    deg: "°",
    times: "×",
    divide: "÷",
    minus: "−",
    plusmn: "±",
    euro: "€",
    pound: "£",
    yen: "¥",
    cent: "¢",
    sect: "§",
    para: "¶",
    frac12: "½",
    frac14: "¼",
    frac34: "¾",
};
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
export function extractHtmlText(html) {
    let out = "";
    let pendingBreak = 0;
    let pendingSpace = false;
    let title;
    const skipped = [];
    let pre = 0;
    const flush = () => {
        if (out !== "") {
            if (pendingBreak > 0)
                out += pendingBreak >= 2 ? "\n\n" : "\n";
            else if (pendingSpace)
                out += " ";
        }
        pendingBreak = 0;
        pendingSpace = false;
    };
    const lineBreak = (n) => {
        pendingBreak = Math.min(2, Math.max(pendingBreak, n));
        pendingSpace = false;
    };
    const text = (raw) => {
        if (skipped.length > 0 || raw === "")
            return;
        let s = decodeEntities(raw);
        if (pre > 0) {
            if (s === "")
                return;
            flush();
            out += s;
            return;
        }
        s = s.replace(/\s+/g, " ");
        if (s.startsWith(" ")) {
            if (pendingBreak === 0)
                pendingSpace = true;
            s = s.slice(1);
        }
        const trailing = s.endsWith(" ");
        if (trailing)
            s = s.slice(0, -1);
        if (s !== "") {
            flush();
            out += s;
        }
        if (trailing && pendingBreak === 0)
            pendingSpace = true;
    };
    let i = 0;
    const n = html.length;
    while (i < n) {
        const lt = html.indexOf("<", i);
        if (lt === -1) {
            text(html.slice(i));
            break;
        }
        text(html.slice(i, lt));
        i = lt;
        const next = html[i + 1] ?? "";
        if (html.startsWith("<!--", i)) {
            const end = html.indexOf("-->", i + 4);
            i = end === -1 ? n : end + 3;
            continue;
        }
        if (next === "!" || next === "?") {
            const end = html.indexOf(">", i);
            i = end === -1 ? n : end + 1;
            continue;
        }
        const closing = next === "/";
        const nameStart = closing ? i + 2 : i + 1;
        if (!/[a-zA-Z]/.test(html[nameStart] ?? "")) {
            // A bare "<" is text.
            text("<");
            i++;
            continue;
        }
        // Scan to the tag's end, skipping quoted attribute values. Linear: an
        // unterminated quote consumes the rest of the document.
        let j = nameStart;
        while (j < n && !/[\s/>]/.test(html[j]))
            j++;
        const name = html.slice(nameStart, j).toLowerCase();
        let quote = "";
        while (j < n) {
            const c = html[j];
            if (quote !== "") {
                if (c === quote)
                    quote = "";
            }
            else if (c === '"' || c === "'") {
                quote = c;
            }
            else if (c === ">") {
                break;
            }
            j++;
        }
        const selfClosing = html[j - 1] === "/";
        i = j + 1;
        if (closing) {
            if (name === "body" || name === "html")
                skipped.length = 0;
            const at = skipped.lastIndexOf(name);
            if (at !== -1) {
                skipped.length = at;
                continue;
            }
            if (PRE.has(name) && pre > 0)
                pre--;
        }
        else if (RAW_TEXT.has(name)) {
            const end = new RegExp(`</${name}[\\s/>]`, "gi");
            end.lastIndex = i;
            const match = end.exec(html);
            const content = html.slice(i, match ? match.index : n);
            if (name === "title" && title === undefined) {
                title = decodeEntities(content).replace(/\s+/g, " ").trim();
            }
            if (match) {
                const close = html.indexOf(">", match.index);
                i = close === -1 ? n : close + 1;
            }
            else {
                i = n;
            }
            continue;
        }
        else if (SKIPPED.has(name)) {
            if (!selfClosing)
                skipped.push(name);
            continue;
        }
        else if (PRE.has(name)) {
            pre++;
        }
        if (skipped.length > 0)
            continue;
        if (BLOCKS.has(name) || PRE.has(name))
            lineBreak(2);
        else if (name === "br" && !closing) {
            pendingBreak = Math.min(2, pendingBreak + 1);
            pendingSpace = false;
        }
        else if (LINES.has(name))
            lineBreak(1);
        else if (CELLS.has(name) && out !== "" && pendingBreak === 0) {
            pendingSpace = true;
        }
    }
    return title ? { text: out, title } : { text: out };
}
function decodeEntities(text) {
    if (!text.includes("&"))
        return text;
    return text.replace(/&(?:#(\d{1,7});?|#[xX]([0-9a-fA-F]{1,6});?|([a-zA-Z][a-zA-Z0-9]{1,31});)/g, (match, dec, hex, named) => {
        if (named !== undefined)
            return ENTITIES[named] ?? match;
        const code = dec !== undefined ? Number(dec) : parseInt(hex, 16);
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
            return "�";
        return String.fromCodePoint(code);
    });
}
