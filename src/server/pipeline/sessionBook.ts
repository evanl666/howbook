/**
 * Glue between a parsed coding-agent session and a book about it: the steps
 * the model may cite as [e12], and the citations turned into sources the reader can open.
 */
import * as fs from "node:fs";
import * as schema from "../../shared/schema";
import * as sessions from "../sessions";

/** Characters of a step shown in its citation tooltip and source list. */
export const EXCERPT_CHARS = 600;

const cache = new Map<string, { mtime: number; session: sessions.ParsedSession }>();

/**
 * The book's session, parsed (cached until the log changes).
 *
 * @returns undefined when the book has no session or its log is gone.
 */
export function load(book: Pick<schema.Book, "session">): sessions.ParsedSession | undefined {
  const ref = book.session;
  if (!ref) return undefined;
  let mtime: number;
  try {
    mtime = fs.statSync(ref.file).mtimeMs;
  } catch {
    return undefined;
  }
  const hit = cache.get(ref.file);
  if (hit && hit.mtime === mtime) return hit.session;
  const session = sessions.parseSession(ref.agent, ref.file);
  cache.set(ref.file, { mtime, session });
  return session;
}

/** Ids e1..eN for a session with `count` steps: every step may be cited. */
export function stepIds(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `e${i + 1}`);
}

const CITE = /\[e(\d{1,5})\]/g;

function scan(text: string | undefined, into: Set<number>): void {
  if (!text) return;
  for (const m of text.matchAll(CITE)) into.add(Number(m[1]));
}

function scanSteps(steps: schema.Step[], into: Set<number>): void {
  for (const st of steps) {
    scan(st.narration, into);
    for (const r of st.refs ?? []) if (r.type === "source" && /^e\d+$/.test(r.sourceId)) into.add(Number(r.sourceId.slice(1)));
  }
}

/** Step numbers cited anywhere in these blocks (markdown [e12] or scene refs). */
export function citedSteps(blocks: schema.Block[]): Set<number> {
  const out = new Set<number>();
  for (const b of blocks) {
    if (b.type === "markdown" || b.type === "callout") scan(b.md, out);
    else if (b.type === "quiz") scan(b.explanation, out);
    else if (b.type === "scene") {
      scanSteps(b.scene.steps, out);
      for (const br of b.scene.branches ?? []) scanSteps(br.steps, out);
    }
  }
  return out;
}

/** A session step as a source: what the reader sees when they open a citation. */
export function stepSource(step: sessions.SessionStep): schema.Source {
  const body = step.kind === "tool" ? `${step.text}${step.result ? `\n→ ${step.failed ? "FAILED: " : ""}${step.result}` : step.failed ? "\n→ FAILED" : ""}` : step.text;
  return {
    id: `e${step.n}`,
    title: sessions.stepTitle(step),
    excerpt: body.length > EXCERPT_CHARS ? `${body.slice(0, EXCERPT_CHARS)}…` : body,
    kind: "session",
  };
}

/**
 * Adds every step cited in `blocks` to the book's sources (once each).
 *
 * @param book - Mutated in place.
 * @param blocks - Newly written blocks.
 * @param steps - The session's parsed steps; citations to missing steps are ignored.
 */
export function addCited(book: schema.Book, blocks: schema.Block[], steps: sessions.SessionStep[]): void {
  const have = new Set(book.sources.map((s) => s.id));
  const added = [...citedSteps(blocks)].sort((a, b) => a - b);
  for (const n of added) {
    const step = steps[n - 1];
    if (!step || have.has(`e${n}`)) continue;
    book.sources.push(stepSource(step));
    have.add(`e${n}`);
  }
}
