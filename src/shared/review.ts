/** Spaced review of note cards: a simple, predictable schedule (SM-2 style, fixed ease). */

export type Grade = "again" | "good" | "easy";

/** First interval for a new card answered "good": tomorrow. */
export const FIRST_INTERVAL_DAYS = 1;
/** Growth per "good": the classic SM-2 default ease. */
export const GOOD_EASE = 2.5;
/** Growth per "easy": a bigger jump for cards that are clearly known. */
export const EASY_EASE = 4;
/** Longest gap, so no card disappears for good. */
export const MAX_INTERVAL_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Next review for a card.
 *
 * @param interval - The current interval in days (0 or undefined for a new card).
 * @param grade - How well the reader recalled it.
 * @param now - The current time.
 * @returns The new interval in days and the due date (ISO). "again" makes it due in 10 minutes.
 */
export function schedule(interval: number | undefined, grade: Grade, now = new Date()): { interval: number; due: string } {
  if (grade === "again") return { interval: 0, due: new Date(now.getTime() + 10 * 60 * 1000).toISOString() };
  const current = interval && interval > 0 ? interval : 0;
  const next = current === 0 ? (grade === "easy" ? FIRST_INTERVAL_DAYS * EASY_EASE : FIRST_INTERVAL_DAYS) : current * (grade === "easy" ? EASY_EASE : GOOD_EASE);
  const days = Math.min(MAX_INTERVAL_DAYS, Math.round(next));
  return { interval: days, due: new Date(now.getTime() + days * DAY_MS).toISOString() };
}

/** Most characters of surrounding text shown on the back of a card. */
export const CONTEXT_CHARS = 700;
/** Characters of the quote used to find its paragraph; long enough to be unique, short enough to survive small edits. */
const QUOTE_PROBE_CHARS = 30;

/**
 * The paragraph a card's quote came from, without citation markers.
 *
 * @param text - The block's text (markdown); may be empty.
 * @param quote - The selected text, if any.
 * @returns The paragraph holding the quote, else the first paragraph; "" for empty text.
 */
export function cardContext(text: string, quote?: string): string {
  const clean = text.replace(/\s?\[s\d+\]/g, "");
  const paras = clean.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !/^#{1,6}\s/.test(p));
  if (!paras.length) return "";
  const flat = (s: string) => s.replace(/[*_`]/g, "").replace(/\s+/g, " ");
  const probe = quote ? flat(quote).trim().slice(0, QUOTE_PROBE_CHARS) : "";
  const hit = (probe && paras.find((p) => flat(p).includes(probe))) || paras[0]!;
  return hit.length > CONTEXT_CHARS ? `${hit.slice(0, CONTEXT_CHARS).trimEnd()}…` : hit;
}
