import { htmlToText } from "./extract.mjs";
import { getConfig } from "./config.mjs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class JobError extends Error {}

const LOOPBACK_HOST = [/^localhost$/i, /^127\./, /^::1$/, /^\[::1\]$/];
const PRIVATE_HOST = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /\.local$/i,
  /^\[?f[cd][0-9a-f]{2}:/i,
  /^\[?fe80:/i,
  /^\[?::ffff:/i
];

const PRIVATE_IP = [
  /^10\./,
  /^127\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^0\./,
  /^224\./,
  /^24\d\./,
  /^\[?f[cd][0-9a-f]{2}:/i,
  /^\[?fe80:/i,
  /^\[?::1\]?$/,
  /^\[?::ffff:/i
];

export function isPublicAddress(address, allowLocal = false) {
  const value = String(address || "").replace(/^\[|\]$/g, "");
  if (!value) return false;
  const loopback = value === "::1" || value.startsWith("127.");
  if (loopback) return allowLocal;
  return !PRIVATE_IP.some((re) => re.test(value));
}

async function assertResolvesPublic(url, allowLocal) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!isPublicAddress(host, allowLocal)) {
      throw new JobError("That link points at a private address. Paste the posting text instead.");
    }
    return;
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new JobError("That link's host could not be resolved. Paste the posting text instead.");
  }
  if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address, allowLocal))) {
    throw new JobError("That link resolves to a private address. Paste the posting text instead.");
  }
}

const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 3_000_000;

// SSRF guard. Literal hosts only: a public name that resolves to loopback is not
// caught here, which is acceptable for a single-user local tool.
export function assertFetchableUrl(raw, allowLocal = false) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new JobError("That does not look like a valid link. Paste the posting text instead.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new JobError("Only http and https links can be read.");
  }
  if (url.username || url.password) throw new JobError("Links with embedded credentials are refused.");
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST.some((re) => re.test(host))) {
    throw new JobError("Private network links are blocked. Paste the posting text instead.");
  }
  if (!allowLocal && LOOPBACK_HOST.some((re) => re.test(host))) {
    throw new JobError("Local links are blocked. Paste the posting text instead.");
  }
  return url;
}

export function nextHop(current, location, allowLocal = false) {
  let url;
  try {
    url = new URL(location, current);
  } catch {
    throw new JobError("That link redirected to an address that cannot be read.");
  }
  return assertFetchableUrl(url.href, allowLocal);
}

function titleFromHtml(html) {
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  if (og) return og[1].trim().slice(0, 140);
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return title ? htmlToText(title[1]).slice(0, 140) : "";
}

async function readCapped(res, limit) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

async function fetchPosting(start, allowLocal, signal) {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    await assertResolvesPublic(current, allowLocal);
    const res = await fetch(current, {
      redirect: "manual",
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1"
      },
      signal
    });
    // Every hop is re-validated before the next request, so a public URL cannot
    // bounce the server onto a private address.
    if (![301, 302, 303, 307, 308].includes(res.status)) return { res, url: current };
    const location = res.headers.get("location");
    if (!location) throw new JobError("That link redirected without a destination. Paste the posting text instead.");
    if (hop === MAX_REDIRECTS) throw new JobError("That link redirects too many times. Paste the posting text instead.");
    current = nextHop(current, location, allowLocal);
    try { await res.body?.cancel(); } catch { /* connection already closed */ }
  }
  throw new JobError("That link redirects too many times. Paste the posting text instead.");
}

export async function loadJob({ url, text, allowLocal = getConfig().allowLocalFetch }) {
  const pasted = String(text || "").trim();
  if (pasted.length >= 200) {
    return {
      text: pasted.slice(0, 24000),
      title: pasted.split("\n")[0].slice(0, 140),
      company: "",
      url: url ? String(url).slice(0, 500) : "",
      source: "pasted"
    };
  }
  if (!url) {
    throw new JobError("Add a job link or paste the posting text (at least 200 characters).");
  }
  const target = assertFetchableUrl(url, allowLocal);

  let fetched;
  try {
    fetched = await fetchPosting(target, allowLocal, AbortSignal.timeout(25000));
  } catch (err) {
    if (err instanceof JobError) throw err;
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new JobError("That site did not answer within 25 seconds. Paste the posting text instead.");
    }
    throw new JobError("Could not reach that link. Paste the posting text instead.");
  }

  const { res, url: finalUrl } = fetched;
  if ([401, 403, 429, 999].includes(res.status)) {
    throw new JobError(`That site blocks automated reading (HTTP ${res.status}). Open the posting, copy the text, and paste it here.`);
  }
  if (!res.ok) throw new JobError(`That link returned HTTP ${res.status}. Paste the posting text instead.`);

  const type = res.headers.get("content-type") || "";
  if (!/text\/|html|json/i.test(type)) throw new JobError("That link is not a web page. Paste the posting text instead.");

  const html = await readCapped(res, MAX_HTML_BYTES);
  const textOut = htmlToText(html).slice(0, 24000);
  if (textOut.length < 200) {
    throw new JobError("Almost no text could be read from that page. Paste the posting text instead.");
  }
  return {
    text: textOut,
    title: titleFromHtml(html),
    company: "",
    url: String(finalUrl).slice(0, 500),
    source: "url"
  };
}
