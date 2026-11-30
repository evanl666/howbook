/**
 * Sharing a book: a clean copy with the reader's private things left out
 * (notes, tags, questions, session excerpts, local paths, keys), as one HTML
 * file or as a secret gist the hosted viewer reads; and the way back in,
 * importing a shared file or link as an editable copy.
 */
import * as childProcess from "node:child_process";
import * as os from "node:os";
import * as schema from "../shared/schema";
import * as exporter from "./export";
import * as inputs from "./inputs";
import * as blocks from "./pipeline/blocks";

/** Bumped when the shared JSON changes shape in a way older importers can't read. */
export const SHARE_FORMAT = 1;
/** The gist file the hosted viewer and the importer read. */
export const GIST_FILE = "howbook.json";
/** The read-only viewer on HowBook's GitHub Pages; it only fetches the gist named after `#`. */
export const DEFAULT_VIEWER_URL = "https://evanl666.github.io/howbook/";
/** A gist upload of a long book (about 1 MB) over a slow link, with room to spare. */
export const GH_TIMEOUT_MS = 30_000;
/** `gh` output is a gist's JSON, which echoes the whole book back. */
const GH_MAX_BUFFER = 64 * 1024 * 1024;
const REDACTED = "[redacted]";

/** What the sharer chose to put in. Everything personal is off unless they turn it on. */
export interface ShareOptions {
  /** Notes, highlights, cards and "read later" marks. */
  notes: boolean;
  /** Tags on the book, its chapters and notes. */
  tags: boolean;
  /** Questions asked with Ask, and their answers. */
  threads: boolean;
  /** Excerpts of the agent session, code and commits behind the book's sources. */
  excerpts: boolean;
}

export const PRIVATE: ShareOptions = {
  notes: false,
  tags: false,
  threads: false,
  excerpts: false,
};

/** What a shared file or gist holds. */
export interface SharedBook {
  kind: "book";
  book: schema.Book;
  share: { format: number; sharedAt: string; includes: ShareOptions };
}

/** A share or import failure, with one plain line for the reader. */
export class ShareError extends Error {}

/** Where shared links open; set HOWBOOK_VIEWER_URL to host the viewer yourself. */
export function viewerUrl(): string {
  const url = process.env.HOWBOOK_VIEWER_URL?.trim() || DEFAULT_VIEWER_URL;
  return url.endsWith("/") || url.includes("?") ? url : `${url}/`;
}

/** Options from a query string or body: only an explicit true turns a part on. */
export function options(raw: Partial<Record<keyof ShareOptions, unknown>> | undefined): ShareOptions {
  const on = (v: unknown) => v === true || v === "1" || v === "true";
  return {
    notes: on(raw?.notes),
    tags: on(raw?.tags),
    threads: on(raw?.threads),
    excerpts: on(raw?.excerpts),
  };
}

// Keys and tokens that must never leave the computer, by their well-known shapes.
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
// "Bearer <token>" and "api_key: <value>": the name stays, a long random-looking value goes.
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g;
const NAMED_SECRET = /\b((?:api[_-]?key|secret|token|password|passwd|access[_-]?key)["']?\s*[:=]\s*["']?)([A-Za-z0-9_+/=-]{16,})/gi;
// Someone's home folder, wherever it shows up; "example.com/home/x" (inside a URL) is left alone.
const HOME_PATHS = [/(?<![\w.-])\/Users\/[^/\s"'`)\]]+/g, /(?<![\w.-])\/home\/[^/\s"'`)\]]+/g, /\b[A-Za-z]:\\Users\\[^\\\s"'`)\]]+/g];

function looksRandom(s: string): boolean {
  return /\d/.test(s) && /[A-Za-z]/.test(s);
}

/**
 * Removes keys, tokens and home-folder paths from one string.
 *
 * @param home - This computer's home folder, replaced by "~" first so its exact path never leaks.
 */
export function scrub(text: string, home: string = os.homedir()): string {
  let out = text;
  if (home && home.length > 1) out = out.split(home).join("~");
  for (const re of HOME_PATHS) out = out.replace(re, "~");
  for (const re of SECRET_PATTERNS) out = out.replace(re, REDACTED);
  out = out.replace(BEARER, `$1${REDACTED}`);
  out = out.replace(NAMED_SECRET, (all, name: string, value: string) => (looksRandom(value) ? `${name}${REDACTED}` : all));
  return out;
}

/** Every string in a JSON-shaped value, scrubbed; keys stay as they are. */
export function scrubDeep<T>(value: T, home: string = os.homedir()): T {
  if (typeof value === "string") return scrub(value, home) as T;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, home)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, home);
    return out as T;
  }
  return value;
}

function safeUrl(url: string | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

function blockOf(book: schema.Book, anchor: schema.Anchor): schema.Block | undefined {
  return book.chapters.find((c) => c.id === anchor.chapterId)?.blocks.find((b) => b.id === anchor.blockId);
}

/**
 * A copy of the book that is safe to give away: written chapters only, no
 * history or drafts, no local paths or keys, and only the personal parts the
 * sharer turned on.
 *
 * @param book - The book as saved; it is not changed.
 * @param opts - What to include; defaults to nothing personal.
 * @param home - Home folder to scrub (tests pass their own).
 */
export function shareable(book: schema.Book, opts: ShareOptions = PRIVATE, home: string = os.homedir()): schema.Book {
  const b: schema.Book = structuredClone(book);
  b.chapters = b.chapters.filter((c) => c.status === "done").map((c) => ({ ...c, error: undefined }));
  const chapterIds = new Set(b.chapters.map((c) => c.id));
  b.material = undefined;
  b.knows = "";
  b.versions = [];
  b.revising = [];
  b.progress = [];
  b.kept = [];
  b.error = undefined;
  b.costUsd = 0;
  b.published = undefined;
  b.imported = undefined;
  b.status = "ready";
  if (b.session) b.session = { ...b.session, file: "", cwd: "" };
  if (b.repo) b.repo = { ...b.repo, root: "" };
  b.sources = b.sources.map((s) => {
    const out: schema.Source = { ...s, url: safeUrl(s.url) };
    if (!opts.excerpts && (s.kind === "session" || s.kind === "code" || s.kind === "commit")) delete out.excerpt;
    return out;
  });
  b.notes = opts.notes ? b.notes.filter((n) => chapterIds.has(n.anchor.chapterId)) : [];
  b.threads = opts.threads ? b.threads.filter((t) => t.status === "done" && chapterIds.has(t.anchor.chapterId)) : [];
  if (!opts.tags) {
    b.tags = [];
    for (const c of b.chapters) c.tags = [];
    for (const n of b.notes) n.tags = [];
  }
  // A note that matched its block still matches after scrubbing, so it isn't flagged as stale.
  const fresh = new Set(b.notes.filter((n) => n.blockHash && n.anchor.blockId && blockOf(b, n.anchor) && blocks.blockHash(blockOf(b, n.anchor)!) === n.blockHash).map((n) => n.id));
  const clean = scrubDeep(b, home);
  for (const n of clean.notes) {
    const block = fresh.has(n.id) ? blockOf(clean, n.anchor) : undefined;
    if (block) n.blockHash = blocks.blockHash(block);
  }
  return schema.Book.parse(clean);
}

/** The shared JSON for a book. */
export function sharedData(book: schema.Book, opts: ShareOptions = PRIVATE, now = new Date()): SharedBook {
  return {
    kind: "book",
    book: shareable(book, opts),
    share: {
      format: SHARE_FORMAT,
      sharedAt: now.toISOString(),
      includes: opts,
    },
  };
}

/** The book as one HTML file that opens in any browser, offline. */
export function shareHtml(book: schema.Book, opts: ShareOptions = PRIVATE): string {
  return exporter.exportHtml(sharedData(book, opts));
}

/** A single diagram's export, cleaned the same way (no excerpts, paths or keys). */
export function shareableFlow(flow: schema.Flow, home: string = os.homedir()): schema.Flow {
  const f: schema.Flow = { ...structuredClone(flow), progress: [], costUsd: 0 };
  f.sources = f.sources.map((s) => {
    const out: schema.Source = { ...s, url: safeUrl(s.url) };
    if (s.kind === "session" || s.kind === "code" || s.kind === "commit") delete out.excerpt;
    return out;
  });
  return schema.Flow.parse(scrubDeep(f, home));
}

const DATA_SCRIPT = /<script[^>]*\bid=["']howbook-data["'][^>]*>([\s\S]*?)<\/script>/i;

/**
 * Reads a shared HowBook: an exported HTML file, or the JSON from a link's gist.
 *
 * @throws ShareError when the text is not a HowBook share or is damaged.
 */
export function readShared(text: string): { kind: "book"; book: schema.Book } | { kind: "flow"; flow: schema.Flow } {
  const t = text.trim();
  const json = t.startsWith("{") ? t : DATA_SCRIPT.exec(t)?.[1];
  if (!json) throw new ShareError("This isn't a shared HowBook: it has no book in it.");
  let raw: {
    kind?: unknown;
    book?: unknown;
    flow?: unknown;
    share?: { format?: unknown };
  };
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ShareError("This shared book is damaged and can't be read.");
  }
  if (typeof raw.share?.format === "number" && raw.share.format > SHARE_FORMAT) throw new ShareError("This book was shared from a newer HowBook. Update HowBook to import it.");
  if (raw.kind === "flow") {
    const flow = schema.Flow.safeParse(raw.flow);
    if (flow.success && flow.data.scene) return { kind: "flow", flow: flow.data };
  }
  if (raw.kind === "book") {
    const book = schema.Book.safeParse(raw.book);
    if (book.success) return { kind: "book", book: book.data };
  }
  throw new ShareError("This shared book is damaged and can't be read.");
}

/**
 * A shared book (or diagram) as a new, editable book in this Library. Nothing
 * from the file can point at this computer: session logs and repository
 * folders are cleared, and links that aren't http(s) are dropped.
 */
export function toLocalBook(data: ReturnType<typeof readShared>, link?: string, now = new Date()): schema.Book {
  const at = now.toISOString();
  const imported = { at, link: safeUrl(link) };
  if (data.kind === "flow") {
    const f = data.flow;
    const out: schema.Block[] = [];
    if (f.intro.trim())
      out.push({
        id: blocks.newId("md"),
        type: "markdown",
        md: f.intro.trim(),
      });
    out.push({ id: blocks.newId("scene"), type: "scene", scene: f.scene! });
    return schema.Book.parse({
      id: blocks.newId("book"),
      schemaVersion: 1,
      title: f.title,
      mode: "diagram",
      prompt: f.prompt,
      level: f.level,
      language: f.language,
      provider: "",
      depth: "quick",
      origin: f.origin,
      status: "ready",
      sources: f.sources.map((s) => ({ ...s, url: safeUrl(s.url) })),
      chapters: [
        {
          id: blocks.newId("ch"),
          kind: "lead",
          title: f.title,
          status: "done",
          blocks: out,
          tags: [],
        },
      ],
      titleSettled: true,
      imported,
      createdAt: at,
      updatedAt: at,
    });
  }
  const b: schema.Book = structuredClone(data.book);
  b.id = blocks.newId("book");
  b.status = "ready";
  b.error = undefined;
  b.progress = [];
  b.versions = [];
  b.revising = [];
  b.costUsd = 0;
  b.published = undefined;
  b.imported = imported;
  // The sharer's model may not exist here: use whichever this reader has.
  b.provider = "";
  b.chapters = b.chapters.filter((c) => c.status === "done");
  b.threads = b.threads.filter((t) => t.status === "done");
  if (b.session) b.session = { ...b.session, file: "", cwd: "" };
  if (b.repo) b.repo = { ...b.repo, root: "" };
  b.sources = b.sources.map((s) => ({ ...s, url: safeUrl(s.url) }));
  b.titleSettled = true;
  b.createdAt = at;
  b.updatedAt = at;
  return schema.Book.parse(b);
}

const GIST_HASH = /#gist=([\w-]+)\/([0-9a-f]{8,})/i;
const GIST_PAGE = /^https?:\/\/gist\.github\.com\/([\w-]+)\/([0-9a-f]{8,})/i;

/** True for a HowBook share link or a gist page: the home box imports these instead of reading them as articles. */
export function isShareLink(text: string): boolean {
  const t = text.trim();
  return GIST_HASH.test(t) || GIST_PAGE.test(t);
}

/** Where to download a shared link's data: a gist's raw JSON, or the URL itself (a hosted HTML file). */
export function dataUrl(link: string): string {
  const t = link.trim();
  const m = GIST_HASH.exec(t) ?? GIST_PAGE.exec(t);
  if (m) return `https://gist.githubusercontent.com/${m[1]}/${m[2]}/raw/${GIST_FILE}`;
  if (!/^https?:\/\//i.test(t)) throw new ShareError("Paste a HowBook share link, or drop the shared .html file.");
  return t;
}

/** Downloads and reads a shared link. */
export async function fetchShared(link: string): Promise<ReturnType<typeof readShared>> {
  const url = dataUrl(link);
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(inputs.FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new ShareError("Couldn't reach that link. Check your connection and try again.");
  }
  if (res.status === 404) throw new ShareError("That link no longer works: the book was unpublished.");
  if (!res.ok) throw new ShareError(`That link answered ${res.status}.`);
  const text = await res.text();
  if (text.length > inputs.MAX_DOWNLOAD_BYTES) throw new ShareError("That shared book is too large to import.");
  return readShared(text);
}

/** Runs the GitHub CLI and returns what it printed. */
export type GhRunner = (args: string[], input?: string) => Promise<string>;

/** An error from `gh`, with what it printed so the reason can be shown. */
export class GhError extends Error {
  constructor(
    message: string,
    readonly missing = false,
  ) {
    super(message);
  }
}

export const runGh: GhRunner = (args, input) =>
  new Promise((resolve, reject) => {
    const child = childProcess.execFile(process.env.HOWBOOK_GH || "gh", args, { timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
        reject(new GhError((stderr || err.message).trim(), missing));
      } else resolve(stdout);
    });
    child.stdin?.end(input ?? "");
  });

/** Whether links can be made: `gh` installed and signed in, and as whom. */
export async function ghStatus(run: GhRunner = runGh): Promise<{ ok: boolean; login?: string; why?: string }> {
  try {
    const login = (await run(["api", "user", "--jq", ".login"])).trim();
    return login ? { ok: true, login } : { ok: false, why: "Sign in with `gh auth login` to make links." };
  } catch (e) {
    return {
      ok: false,
      why: e instanceof GhError && e.missing ? "Install the GitHub CLI (gh) to make links." : "Sign in with `gh auth login` to make links.",
    };
  }
}

interface GistReply {
  id: string;
  html_url: string;
  owner?: { login?: string };
}

function gistBody(book: schema.Book, opts: ShareOptions, isNew: boolean): string {
  const content = JSON.stringify(sharedData(book, opts));
  return JSON.stringify({
    ...(isNew ? { public: false } : {}),
    description: `HowBook · ${scrub(book.title)}`,
    files: { [GIST_FILE]: { content } },
  });
}

function published(reply: GistReply, opts: ShareOptions, now: Date): schema.Published {
  const owner = reply.owner?.login ?? "";
  return {
    gistId: reply.id,
    owner,
    gistUrl: reply.html_url,
    url: `${viewerUrl()}#gist=${owner}/${reply.id}`,
    at: now.toISOString(),
    includes: opts,
  };
}

function ghReason(e: unknown): ShareError {
  if (e instanceof GhError && e.missing) return new ShareError("Install the GitHub CLI (gh) to make links.");
  const msg = (e as Error).message;
  if (/auth|login|401|403/i.test(msg)) return new ShareError("GitHub said no. Sign in again with `gh auth login`.");
  return new ShareError(`GitHub couldn't save the link: ${msg.split("\n")[0]}`);
}

/**
 * Publishes the book as a secret gist on the reader's own GitHub account (or
 * updates the one it was published to), and returns the link.
 */
export async function publish(book: schema.Book, opts: ShareOptions, run: GhRunner = runGh, now = new Date()): Promise<schema.Published> {
  if (book.published) {
    try {
      const reply = JSON.parse(await run(["api", "-X", "PATCH", `gists/${book.published.gistId}`, "--input", "-"], gistBody(book, opts, false))) as GistReply;
      return published(reply, opts, now);
    } catch (e) {
      // Deleted on GitHub in the meantime: make a new one below.
      if (!(e instanceof GhError) || !/404|not found/i.test(e.message)) throw ghReason(e);
    }
  }
  try {
    const reply = JSON.parse(await run(["api", "gists", "--input", "-"], gistBody(book, opts, true))) as GistReply;
    return published(reply, opts, now);
  } catch (e) {
    throw ghReason(e);
  }
}

/** Deletes the book's gist so its link stops working. A gist already gone counts as done. */
export async function unpublish(gistId: string, run: GhRunner = runGh): Promise<void> {
  try {
    await run(["api", "-X", "DELETE", `gists/${gistId}`]);
  } catch (e) {
    if (e instanceof GhError && /404|not found/i.test(e.message)) return;
    throw ghReason(e);
  }
}
