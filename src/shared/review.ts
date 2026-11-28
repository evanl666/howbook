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
