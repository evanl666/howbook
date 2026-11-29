/**
 * Book titles: an instant draft from the reader's request, and the rules a model-made title must meet.
 */

/** Words kept in a draft title; past this it reads like the prompt, not a title. */
export const MAX_DRAFT_WORDS = 9;
/** Characters kept in a draft title for scripts without spaces (Chinese, Japanese): about 9 words' worth. */
export const MAX_DRAFT_CJK_CHARS = 20;
/** Words allowed in a model-made title; a longer reply is not a title. */
export const MAX_TITLE_WORDS = 10;
/** Characters allowed in a model-made title. */
export const MAX_TITLE_CHARS = 80;

/** Polite openers that add nothing to a title. */
const FILLER = /^(?:(?:hey|hi|ok(?:ay)?|so)[,!\s]+)?(?:please\s+|pls\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?|i\s+(?:want|would like|'d like)\s+to\s+(?:know|learn|understand)\s+|help\s+me\s+(?:understand|learn)\s+|tell\s+me\s+|teach\s+me\s+|explain\s+(?:to\s+me\s+)?)?/i;
/** Where the first clause of a request ends: punctuation (but not the dot in "Node.js"), or a tacked-on "please …" / "and then …". */
const CLAUSE_END = /[?!。？！，；：\n]|[,;.:](?=\s|$)|\s(?:please|pls|and then|then)\s/i;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

/**
 * Makes a short title from a reader's request right away, before any model answers.
 *
 * Takes the first clause, drops polite openers and caps the length at a word
 * boundary, so the page never shows a prompt cut off mid-sentence.
 *
 * @param request The reader's question or topic, any length; may be empty.
 * @returns A title of at most MAX_DRAFT_WORDS words (or MAX_DRAFT_CJK_CHARS for CJK text), or "" when the request has no words.
 */
export function draftTitle(request: string): string {
  const text = request.replace(/\s+/g, " ").trim();
  if (!text) return "";
  // Openers stack ("can you please explain …"), so strip until none is left.
  let stripped = text;
  for (let prev = ""; prev !== stripped; ) {
    prev = stripped;
    stripped = stripped.replace(FILLER, "");
  }
  const clause = (stripped.split(CLAUSE_END)[0] ?? "").trim() || stripped;
  let title: string;
  if (CJK.test(clause) && !clause.includes(" ")) {
    title = clause.length > MAX_DRAFT_CJK_CHARS ? `${clause.slice(0, MAX_DRAFT_CJK_CHARS)}…` : clause;
  } else {
    const words = clause.split(" ");
    title = words.length > MAX_DRAFT_WORDS ? `${words.slice(0, MAX_DRAFT_WORDS).join(" ")}…` : clause;
  }
  title = title.replace(/[\s"'“”‘’`*#-]+$/u, "").replace(/^[\s"'“”‘’`*#-]+/u, "");
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/**
 * Cleans a model's title reply, or rejects it.
 *
 * @param raw The model's title, maybe quoted or with a trailing period.
 * @returns The cleaned title, or undefined when it is empty or too long to be a title.
 */
export function cleanTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const title = raw.replace(/\s+/g, " ").trim().replace(/^["'“”‘’`*]+|["'“”‘’`*.。]+$/gu, "").trim();
  if (!title || title.length > MAX_TITLE_CHARS) return undefined;
  if (!CJK.test(title) && title.split(" ").length > MAX_TITLE_WORDS) return undefined;
  return title;
}
