/**
 * The two kinds of link the hosted viewer opens, shared by the viewer (which
 * fetches them) and the importer (which turns them into a local copy):
 *   #gist=owner/id         a book someone shared as a secret gist
 *   #src=gallery/x.json    a book published next to the viewer, like the gallery
 */

/** The gist file the hosted viewer and the importer read. */
export const GIST_FILE = "howbook.json";

const GIST_HASH = /#gist=([\w-]+)\/([0-9a-f]{8,})$/i;
/**
 * A relative path ending in .json. Every segment starts with a letter, digit,
 * "_" or "-", so there is no "..", no leading "/" and no "//host": the file
 * can only come from the viewer's own site.
 */
const SRC_HASH = /#src=((?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.json)$/i;

const GIST_PAGE = /^https?:\/\/gist\.github\.com\/([\w-]+)\/([0-9a-f]{8,})(?:[/#?]\S*)?$/i;

/** The raw JSON URL of a `#gist=owner/id` link or of the gist's own page, or null. */
export function gistDataUrl(text: string): string | null {
  const t = text.trim();
  const m = GIST_HASH.exec(t) ?? GIST_PAGE.exec(t);
  return m ? `https://gist.githubusercontent.com/${m[1]}/${m[2]}/raw/${GIST_FILE}` : null;
}

/** The path after `#src=`, or null when there is none or it could leave the site. */
export function srcPath(text: string): string | null {
  return SRC_HASH.exec(text.trim())?.[1] ?? null;
}

/** True for a HowBook share link (a gist, a gist page, or a `#src=` book such as the gallery's): the home box imports these instead of reading them as articles. */
export function isShareLink(text: string): boolean {
  return !!gistDataUrl(text) || !!srcDataUrl(text.trim());
}

/**
 * The URL a `#src=` link reads, resolved against the page it is on, or null.
 * `base` must be an http(s) page; a result on another origin is refused.
 */
export function srcDataUrl(base: string, text: string = base): string | null {
  const p = srcPath(text);
  if (!p) return null;
  let page: URL;
  try {
    page = new URL(base);
  } catch {
    return null;
  }
  if (page.protocol !== "https:" && page.protocol !== "http:") return null;
  const url = new URL(p, page);
  return url.origin === page.origin ? url.href : null;
}

const GITHUB_NAME = /^[\w.-]+\/[\w.-]+$/;
const COMMIT = /^[0-9a-f]{7,40}$/i;

/**
 * The GitHub page for lines of a file in a repo book, pinned to the commit the
 * book was written from, or null when the book's repo didn't come from GitHub
 * (a local folder is named without an owner) or has no commit.
 */
export function githubLines(repo: { name: string; head?: string } | undefined, ref: { file: string; startLine: number; endLine: number }): string | null {
  if (!repo || !GITHUB_NAME.test(repo.name) || !repo.head || !COMMIT.test(repo.head)) return null;
  const file = ref.file.replace(/^\.?\//, "").split("/").map(encodeURIComponent).join("/");
  const lines = ref.endLine > ref.startLine ? `L${ref.startLine}-L${ref.endLine}` : `L${ref.startLine}`;
  return `https://github.com/${repo.name}/blob/${repo.head}/${file}#${lines}`;
}
