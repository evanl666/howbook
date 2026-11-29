/**
 * Visual constants for scenes, shared by the live player and the GIF renderer
 * so both read the same: one color per kind of step.
 */
import type * as schema from "./schema";

/** CSS variable per step kind, for the live (themed) player. */
export const KIND_VAR: Record<schema.StepKind, string> = {
  request: "var(--accent)",
  response: "var(--green)",
  event: "var(--purple)",
  async: "var(--teal)",
  internal: "var(--amber)",
  error: "var(--red)",
};

/** Fixed light-theme colors per step kind, for exported images. */
export const KIND_HEX: Record<schema.StepKind, string> = {
  request: "#1d5bd0",
  response: "#1a7a43",
  event: "#8344a3",
  async: "#13757e",
  internal: "#925600",
  error: "#b42f27",
};

/** Plain names for step kinds, shown next to a step. */
export const KIND_LABEL: Record<schema.StepKind, string> = {
  request: "Request",
  response: "Response",
  event: "Event",
  async: "Async",
  internal: "Inside",
  error: "Error",
};

/** Dash pattern per step kind: replies dashed, async dotted, the rest solid. */
export const KIND_DASH: Record<schema.StepKind, number[]> = {
  request: [],
  response: [6, 4],
  event: [],
  async: [2, 4],
  internal: [],
  error: [],
};

/** Icon name (see icons.ts) per actor kind. */
export function actorIcon(kind: schema.ActorKind): string {
  return `kind:${kind}`;
}

/** Smooth start and stop for a packet's trip along its arrow. */
export function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** How long a moving packet travels, at 1× speed. */
export const TRAVEL_MS = 950;
/** Shortest and longest pause on a step while playing, so short steps still register and long ones still move on. */
export const MIN_DWELL_MS = 2600;
export const MAX_DWELL_MS = 9000;
/** Reading pace for the pause after each step: about 35 characters a second plus a beat to look at the diagram. */
const DWELL_BASE_MS = 1400;
const DWELL_PER_CHAR_MS = 28;

/** How long to pause on a step while playing, from how much there is to read. */
export function dwellMs(step: schema.Step): number {
  const chars = step.narration.length + (step.payload?.length ?? 0) / 3;
  return Math.min(MAX_DWELL_MS, Math.max(MIN_DWELL_MS, DWELL_BASE_MS + chars * DWELL_PER_CHAR_MS));
}

/**
 * A chapter goal as a reader-facing line: older books phrase it as
 * "The reader can …"; this drops that lead-in so it reads "Narrate …".
 *
 * @param goal - The goal text; may be empty.
 * @returns The trimmed goal with a capitalized first letter, or "" for empty input.
 */
export function chapterGoal(goal: string): string {
  const g = goal.trim().replace(/^(the )?(reader|learner|you)( will| can| should)?( be able to)?\s+/i, "");
  return g ? g[0]!.toUpperCase() + g.slice(1) : "";
}

/** How each coding agent is named to the reader. */
export const AGENT_LABEL: Record<schema.AgentKind, string> = { claude: "Claude Code", codex: "Codex", copilot: "GitHub Copilot" };
