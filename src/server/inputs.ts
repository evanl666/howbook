/**
 * Turns what a reader hands HowBook into something the pipeline can read:
 * a web page or PDF behind a link, an uploaded PDF, or a GitHub repository
 * (cloned to a local folder so the model can read the code).
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as util from "node:util";
import * as unpdf from "unpdf";
import * as store from "./store";

/** Long enough for a slow site, short enough that a dead link fails while the reader still waits. */
export const FETCH_TIMEOUT_MS = 20_000;
/** Larger pages or PDFs are almost always books or dumps, not one article to learn from. */
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
/** A clone of a medium repository over a home connection; bigger ones should be cloned by hand. */
export const CLONE_TIMEOUT_MS = 180_000;
/** Enough history to see how the code got here, without downloading years of it. */
export const CLONE_DEPTH = 200;
/** Below this, an extracted page is a login wall or a script-only app, not an article. */
export const MIN_ARTICLE_CHARS = 200;

const execFile = util.promisify(childProcess.execFile);

export interface Article {
  title: string;
  text: string;
  url?: string;
  kind: "html" | "pdf" | "text";
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * The readable text of an HTML page: the `<article>` or `<main>` when there is one,
 * without scripts, navigation or footers, with headings and list items on their own lines.
 */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  let body = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of ["script", "style", "noscript", "svg", "template", "iframe"]) body = body.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, "gi"), " ");
  const main = /<article\b[\s\S]*<\/article>/i.exec(body)?.[0] ?? /<main\b[\s\S]*<\/main>/i.exec(body)?.[0];
  if (main) body = main;
  else for (const tag of ["nav", "header", "footer", "aside", "form"]) body = body.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, "gi"), " ");
  const text = decode(
    body
      .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n\n${"#".repeat(Number(n))} `)
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/pre|\/blockquote|\/section)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text };
}

/**
 * The text of a PDF.
 *
 * @throws Error when the file is not a readable PDF or has no text (a scan).
 */
export async function pdfToText(data: Uint8Array, name = "PDF"): Promise<Article> {
  let text: string;
  let title = "";
  try {
    const doc = await unpdf.getDocumentProxy(data);
    const meta = await unpdf.getMeta(doc).catch(() => undefined);
    title = String((meta?.info as Record<string, unknown> | undefined)?.Title ?? "").trim();
    const out = await unpdf.extractText(doc, { mergePages: true });
    text = String(out.text).replace(/[ \t]+/g, " ").trim();
  } catch {
    throw new Error(`Could not read ${name} as a PDF.`);
  }
  if (text.length < MIN_ARTICLE_CHARS) throw new Error(`${name} has almost no text in it (a scan?). Paste the text instead.`);
  return { title: title || name.replace(/\.pdf$/i, ""), text, kind: "pdf" };
}

/**
 * Downloads a web page or PDF and returns its readable text.
 *
 * @throws Error with a one-line reason: a bad link, a failed or slow download, or a page with no article text.
 */
export async function fetchArticle(link: string): Promise<Article> {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error("That link is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https links can be read.");
  let res: Response;
  try {
    res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { "user-agent": "Mozilla/5.0 (HowBook; +https://github.com/evanl666/howbook)", accept: "text/html,application/pdf,text/plain;q=0.9,*/*;q=0.5" } });
  } catch (e) {
    throw new Error(`Could not open ${url.host}: ${(e as Error).name === "TimeoutError" ? "it did not answer in time" : (e as Error).message}.`);
  }
  if (!res.ok) throw new Error(`${url.host} answered ${res.status}.`);
  const size = Number(res.headers.get("content-length") ?? 0);
  if (size > MAX_DOWNLOAD_BYTES) throw new Error("That file is too big to learn from in one go.");
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("That file is too big to learn from in one go.");
  const type = res.headers.get("content-type") ?? "";
  const isPdf = type.includes("pdf") || new TextDecoder().decode(data.slice(0, 5)) === "%PDF-";
  if (isPdf) return { ...(await pdfToText(data, path.basename(url.pathname) || url.host)), url: res.url || url.href };
  const raw = new TextDecoder().decode(data);
  const page = type.includes("html") || /<html|<body|<p\b/i.test(raw.slice(0, 4000)) ? htmlToText(raw) : { title: "", text: raw.trim() };
  if (page.text.length < MIN_ARTICLE_CHARS) throw new Error(`${url.host} gave no readable article text (it may need a login or JavaScript). Paste the text instead.`);
  return { title: page.title || url.host, text: page.text, url: res.url || url.href, kind: "html" };
}

/** `owner/name` (and an optional branch) from a GitHub repository link, or undefined for any other link. */
export function githubRepo(link: string): { owner: string; name: string; branch?: string } | undefined {
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/?#]+))?\/?(?:[?#].*)?$/i.exec(link.trim());
  if (!m) return undefined;
  return { owner: m[1]!, name: m[2]!, branch: m[3] };
}

/**
 * Clones a GitHub repository into HowBook's folder (or reuses an earlier clone) so the model can read it.
 *
 * @returns The local folder.
 * @throws Error when git is missing, the repository does not exist or is private, or the clone is too slow.
 */
export async function cloneGithub(link: string): Promise<string> {
  const repo = githubRepo(link);
  if (!repo) throw new Error("That is not a GitHub repository link.");
  const dir = path.join(store.home(), "repos", `${repo.owner}__${repo.name}${repo.branch ? `__${repo.branch.replace(/[^\w.-]/g, "_")}` : ""}`);
  if (fs.existsSync(path.join(dir, ".git"))) return dir;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const args = ["clone", "--quiet", "--depth", String(CLONE_DEPTH), "--single-branch"];
  if (repo.branch) args.push("--branch", repo.branch);
  args.push(`https://github.com/${repo.owner}/${repo.name}.git`, dir);
  try {
    await execFile("git", args, { timeout: CLONE_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    const err = e as { code?: string; killed?: boolean; stderr?: string };
    if (err.code === "ENOENT") throw new Error("Cloning needs git. Install it, or clone the repository yourself and give its folder.");
    if (err.killed) throw new Error("The clone took too long. Clone it yourself and give its folder.");
    throw new Error(/not found|could not read/i.test(err.stderr ?? "") ? `github.com/${repo.owner}/${repo.name} was not found (or it is private).` : `Could not clone github.com/${repo.owner}/${repo.name}.`);
  }
  return dir;
}
