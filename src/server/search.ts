/** Finding things again across the whole library: book titles, text, notes and questions. */
import * as schema from "../shared/schema";
import * as tagLib from "../shared/tags";
import * as store from "./store";
import * as history from "./pipeline/history";

/** Results returned for one search: a page of them, the best first. */
export const SEARCH_LIMIT = 40;
/** Characters of text shown on each side of a match. */
const SNIPPET_CONTEXT = 70;

export interface Hit {
  bookId: string;
  bookTitle: string;
  chapterId?: string;
  blockId?: string;
  kind: "book" | "chapter" | "text" | "note" | "question";
  /** The words around the match, plain text. */
  snippet: string;
  /** Where the match starts in `snippet`, and how long it is, for highlighting. */
  at: number;
  length: number;
}

function snippet(text: string, words: string[]): { snippet: string; at: number; length: number } | undefined {
  const flat = text.replace(/\[(?:[seu]\d{1,5})\]/gi, "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  if (!words.every((w) => lower.includes(w))) return undefined;
  const first = lower.indexOf(words[0]!);
  const start = Math.max(0, first - SNIPPET_CONTEXT);
  const end = Math.min(flat.length, first + words[0]!.length + SNIPPET_CONTEXT);
  const lead = start > 0 ? "…" : "";
  return { snippet: `${lead}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`, at: first - start + lead.length, length: words[0]!.length };
}

/** Splits a query into its words and its `#tag` terms (normalized like saved tags). */
export function parseQuery(query: string): { words: string[]; tags: string[] } {
  const words: string[] = [];
  const tags: string[] = [];
  for (const term of query.split(/\s+/).filter(Boolean)) {
    if (term.startsWith("#") && term.length > 1) {
      const tag = tagLib.normalizeTag(term);
      if (tag && !tags.includes(tag)) tags.push(tag);
    } else words.push(term.toLowerCase());
  }
  return { words, tags };
}

const hasAll = (have: Iterable<string>, want: string[]): boolean => {
  const set = new Set(have);
  return want.every((t) => set.has(t));
};
const tagged = (title: string): { snippet: string; at: number; length: number } => ({ snippet: title, at: 0, length: 0 });

/**
 * Finds every place in the library that has all the words of `query`
 * (case-insensitive): titles first, then notes, questions and book text.
 * `#tag` terms keep only what carries every such tag, a part inheriting the
 * tags of its chapter and its book. A query of tags alone lists the tagged
 * books, chapters and notes themselves.
 *
 * @returns At most SEARCH_LIMIT hits; a blank query gives `[]`.
 */
export function search(query: string, books: schema.Book[] = store.books.all()): Hit[] {
  const { words, tags } = parseQuery(query);
  if (!words.length && !tags.length) return [];
  const titles: Hit[] = [];
  const notes: Hit[] = [];
  const text: Hit[] = [];
  for (const b of books) {
    const base = { bookId: b.id, bookTitle: b.title };
    const chapterTags = (chapterId: string | undefined) => [...b.tags, ...(b.chapters.find((c) => c.id === chapterId)?.tags ?? [])];
    if (!words.length) {
      // Tags alone: what was tagged, not everything under it.
      if (hasAll(b.tags, tags)) titles.push({ ...base, kind: "book", ...tagged(b.title) });
      for (const c of b.chapters) {
        if (c.tags.some((t) => tags.includes(t)) && hasAll([...b.tags, ...c.tags], tags)) titles.push({ ...base, kind: "chapter", chapterId: c.id, ...tagged(c.title) });
      }
      for (const n of b.notes) {
        if (n.tags.some((t) => tags.includes(t)) && hasAll([...chapterTags(n.anchor.chapterId), ...n.tags], tags))
          notes.push({ ...base, kind: "note", chapterId: n.anchor.chapterId, blockId: n.anchor.blockId, ...tagged(n.text || n.anchor.quote || "Highlight") });
      }
      continue;
    }
    if (hasAll(b.tags, tags)) {
      const t = snippet(`${b.title} ${b.subtitle}`, words);
      if (t) titles.push({ ...base, kind: "book", ...t });
    }
    for (const n of b.notes) {
      if (!hasAll([...chapterTags(n.anchor.chapterId), ...n.tags], tags)) continue;
      const s = snippet(`${n.text} ${n.anchor.quote ?? ""}`, words);
      if (s) notes.push({ ...base, kind: "note", chapterId: n.anchor.chapterId, blockId: n.anchor.blockId, ...s });
    }
    for (const q of b.threads) {
      if (!hasAll(chapterTags(q.anchor.chapterId), tags)) continue;
      const s = snippet(q.question, words);
      if (s) notes.push({ ...base, kind: "question", chapterId: q.anchor.chapterId, blockId: q.anchor.blockId, ...s });
    }
    for (const c of b.chapters) {
      if (!hasAll([...b.tags, ...c.tags], tags)) continue;
      for (const block of c.blocks) {
        const s = snippet(history.textOf(block), words);
        if (s) text.push({ ...base, kind: "text", chapterId: c.id, blockId: block.id, ...s });
      }
    }
  }
  return [...titles, ...notes, ...text].slice(0, SEARCH_LIMIT);
}
