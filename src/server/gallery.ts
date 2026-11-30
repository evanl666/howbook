/**
 * The hosted gallery: example books published next to the viewer on GitHub
 * Pages (docs/gallery/*.json) with an index the viewer lists them from.
 * Gallery books are shared exactly like a link: private by default, minus
 * notes, tags, questions and local paths.
 */
import * as look from "../shared/look";
import type * as schema from "../shared/schema";
import * as share from "./share";

/** A card in the gallery. Mirrors `GalleryItem` in web/src/viewer.tsx. */
export interface GalleryItem {
  file: string;
  title: string;
  kind: "session" | "repo" | "question" | "article";
  label: string;
  blurb: string;
  chapters: number;
  diagrams: number;
}

/** About two lines on a card; the card clamps to three lines anyway. */
export const BLURB_CHARS = 160;

const KIND: Record<schema.Book["mode"], GalleryItem["kind"]> = {
  session: "session",
  repo: "repo",
  topic: "question",
  text: "article",
  diagram: "question",
};

/** Markdown to plain text: no citations, links, emphasis or code ticks. */
function plain(md: string): string {
  return md
    .replace(/\s*\[[a-z]{1,2}\d{1,5}\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cuts text to at most `max` characters at a word boundary, with an ellipsis when it was cut. */
export function clip(text: string, max: number = BLURB_CHARS): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** The card text: the subtitle, or else the opening of the first prose block. Empty when the book has neither. */
export function blurb(book: schema.Book): string {
  if (book.subtitle.trim()) return clip(book.subtitle.trim());
  for (const c of book.chapters) {
    for (const b of c.blocks) if (b.type === "markdown" && plain(b.md)) return clip(plain(b.md));
  }
  return "";
}

/** What the card above the title says: the agent, the repo, the article's site, or "Question". */
export function label(book: schema.Book): string {
  if (book.mode === "session" && book.session) return `${look.AGENT_LABEL[book.session.agent]} session`;
  if (book.mode === "repo" && book.repo?.name) return book.repo.name;
  if (book.mode === "text") {
    const url = book.sources.find((s) => s.url)?.url;
    try {
      return url ? new URL(url).hostname.replace(/^www\./, "") : "Article";
    } catch {
      return "Article";
    }
  }
  return "Question";
}

/**
 * The gallery file and card for one finished book, shared exactly like a
 * private link: no notes, tags, questions or excerpts. Session excerpts stay
 * out even for demo projects, since tool output quotes local folders and the
 * user name.
 *
 * @param book a book with at least one finished chapter
 * @param file the JSON file name, e.g. "micrograd.json"
 * @throws Error when the book has no finished chapter yet
 */
export function entry(book: schema.Book, file: string, now = new Date()): { item: GalleryItem; data: share.SharedBook } {
  const data = share.sharedData(book, share.PRIVATE, now);
  const chapters = data.book.chapters;
  if (!chapters.length) throw new Error(`"${book.title}" has no finished chapter yet.`);
  return {
    data,
    item: {
      file,
      title: data.book.title,
      kind: KIND[book.mode],
      label: label(data.book),
      blurb: blurb(data.book),
      chapters: chapters.length,
      diagrams: chapters.reduce((n, c) => n + c.blocks.filter((b) => b.type === "scene").length, 0),
    },
  };
}
