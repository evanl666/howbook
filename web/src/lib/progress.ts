/**
 * Turns a book's raw progress lines ("Searching: …", "Reading https://…") into what the
 * loading screen shows: one plain status line and the sources read so far.
 */

/** A page or file the model read. */
export interface ReadSource {
  /** Stable key: the URL, or the file name. */
  key: string;
  kind: "web" | "file";
  /** The page's address, for web sources. */
  url?: string;
  /** The site, e.g. "docs.temporal.io", for web sources. */
  host?: string;
  /** The page's title, or a readable name made from its address until the title is known. */
  title: string;
}

export interface ProgressDigest {
  /** What it is doing now, in plain words; "" before anything happened. */
  status: string;
  /** Every source read, first read first, each once. */
  sources: ReadSource[];
}

const READING = /^(?:Ch \d+ · )?Reading (.+)$/;
const CHAPTER = /^Ch (\d+) · /;

/**
 * A readable name for a page from its address, used until its real title arrives:
 * ".../guides/agent-builder-safety" becomes "Agent builder safety".
 *
 * @param url Any http(s) address; one that does not parse is returned as is.
 */
export function nameFromUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const segment = u.pathname.split("/").filter(Boolean).pop();
  if (!segment) return u.hostname.replace(/^www\./, "");
  let words: string;
  try {
    words = decodeURIComponent(segment);
  } catch {
    words = segment;
  }
  words = words.replace(/\.(html?|md|php|aspx?)$/i, "").replace(/[-_+]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : u.hostname;
}

/** "Searching: x" → "Searching the web for “x”"; a "Reading <url>" line names the page. */
function plain(text: string, sources: Map<string, ReadSource>): string {
  const chapter = CHAPTER.exec(text);
  const rest = chapter ? text.slice(chapter[0].length) : text;
  let said = rest;
  if (rest.startsWith("Searching: ")) said = `Searching the web for “${rest.slice("Searching: ".length)}”`;
  else {
    const target = READING.exec(rest)?.[1];
    const source = target ? sources.get(target) : undefined;
    if (source?.kind === "web") said = `Reading ${source.host}`;
  }
  return chapter ? `Chapter ${chapter[1]} · ${said}` : said;
}

/**
 * Digests progress lines for the loading screen.
 *
 * @param lines The book's progress, oldest first; may be empty. Lines may carry a page `title`.
 * @returns The latest status in plain words and the sources read, each once, in reading order.
 */
export function digest(lines: readonly { text: string; title?: string }[]): ProgressDigest {
  const sources = new Map<string, ReadSource>();
  for (const line of lines) {
    const target = READING.exec(line.text.replace(CHAPTER, ""))?.[1]?.trim();
    if (!target || target.includes(" ")) continue;
    const known = sources.get(target);
    if (known) {
      if (line.title) known.title = line.title;
      continue;
    }
    if (/^https?:\/\//.test(target)) {
      let host = target;
      try {
        host = new URL(target).hostname.replace(/^www\./, "");
      } catch {
        // Keep the address as its own site name.
      }
      sources.set(target, { key: target, kind: "web", url: target, host, title: line.title ?? nameFromUrl(target) });
    } else {
      sources.set(target, { key: target, kind: "file", title: target });
    }
  }
  const last = lines[lines.length - 1];
  return { status: last ? plain(last.text, sources) : "", sources: [...sources.values()] };
}
