/** Reader tags on books, chapters and notes: how they are cleaned, shared by the server and the page. */

/** Most tags one book, chapter or note carries; past this a tag list stops helping. */
export const MAX_TAGS = 12;
/** Longest tag, in characters: a word or two. */
export const MAX_TAG_CHARS = 32;

/**
 * A reader's tag as stored: trimmed, without a leading "#", inner spaces as "-", lower case.
 *
 * @returns The tag, or "" when nothing is left (blank or only "#").
 */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim().replace(/\s+/g, "-").toLowerCase().slice(0, MAX_TAG_CHARS);
}

/**
 * A clean tag list: each tag normalized, blanks and repeats dropped, at most MAX_TAGS.
 * An empty list gives `[]`.
 */
export function cleanTags(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of raw.map(normalizeTag)) if (t && !out.includes(t)) out.push(t);
  return out.slice(0, MAX_TAGS);
}
