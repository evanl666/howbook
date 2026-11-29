/**
 * Titles of the web pages a model reads while researching, so the progress feed can say
 * "Activities · docs.temporal.io" instead of a bare URL. Best effort: any failure means no title.
 */
import * as net from "node:net";

/** A page that has not answered by now is skipped; the feed shows its address instead. */
export const PAGE_TITLE_TIMEOUT_MS = 4000;
/** Bytes read from a page: its <title> sits in the first few KB of <head>. */
export const PAGE_TITLE_MAX_BYTES = 64 * 1024;
/** Longest title kept. */
export const MAX_PAGE_TITLE_CHARS = 140;
/** Titles remembered across books, so a source read twice is fetched once. */
export const PAGE_TITLE_CACHE_SIZE = 500;

const cache = new Map<string, Promise<string | undefined>>();

/** The URL in a progress line such as "Reading https://…" or "Ch 2 · Reading https://…", if any. */
export function readingUrl(text: string): string | undefined {
  return /(?:^|· )Reading (https?:\/\/\S+)/.exec(text)?.[1];
}

/**
 * Whether a URL may be fetched from this computer: public http(s) hosts only, never
 * localhost, a private network name or an IP address, so a model cannot make us probe the LAN.
 */
export function fetchable(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIP(host) || !host.includes(".")) return false;
  return !/(?:^|\.)(?:localhost|local|internal|lan|home|corp|intranet)$/.test(host);
}

/**
 * Reads a page's <title>, drops a trailing " | Site name" and decodes common entities.
 *
 * @param html The start of an HTML page.
 * @returns The title, or undefined when the page has none.
 */
export function titleFromHtml(html: string): string | undefined {
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  if (!raw) return undefined;
  let title = raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
  // "Activities | Temporal Platform Documentation" → "Activities" (also "… \ Anthropic"): the site shows next to it anyway.
  const cut = /^(.{8,}?)\s+[|–—·\\-]\s+[^|–—·\\]{2,60}$/.exec(title);
  if (cut?.[1]) title = cut[1];
  return title ? title.slice(0, MAX_PAGE_TITLE_CHARS) : undefined;
}

async function fetchTitle(url: string): Promise<string | undefined> {
  if (!fetchable(url)) return undefined;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(PAGE_TITLE_TIMEOUT_MS),
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (HowBook; page titles)", accept: "text/html" },
    });
    if (!res.ok || !res.body || !(res.headers.get("content-type") ?? "").includes("html")) return undefined;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let html = "";
    while (html.length < PAGE_TITLE_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
      if (/<\/title>/i.test(html)) break;
    }
    void reader.cancel().catch(() => undefined);
    return titleFromHtml(html);
  } catch {
    return undefined;
  }
}

/**
 * The page's title, fetched once and remembered.
 *
 * @param url The page's address, as the model read it.
 * @returns The title, or undefined when the page is private, slow, not HTML or has none.
 */
export function pageTitle(url: string): Promise<string | undefined> {
  let pending = cache.get(url);
  if (!pending) {
    pending = fetchTitle(url);
    cache.set(url, pending);
    if (cache.size > PAGE_TITLE_CACHE_SIZE) cache.delete(cache.keys().next().value!);
  }
  return pending;
}
