import * as crypto from "node:crypto";
import * as schema from "../../shared/schema";
import * as blocks from "./blocks";

/** Versions kept per book; each is one chapter, so a long editing session stays a small file. */
export const MAX_VERSIONS = 40;
/** The reader's notes and questions sent with a request: about 20 notes, so prompts stay small. */
export const READER_CONTEXT_CHARS = 2500;
/** Longest quote or question shown to the model per line of reader context. */
const READER_LINE_CHARS = 200;
/** Earlier questions listed in reader context, newest first. */
const READER_QUESTIONS = 8;

/** A block's readable words, for finding a quote in it again. */
export function textOf(block: schema.Block): string {
  switch (block.type) {
    case "markdown":
      return block.md;
    case "callout":
      return `${block.title ?? ""}\n${block.md}`;
    case "code":
      return `${block.caption ?? ""}\n${block.code}`;
    case "quiz":
      return `${block.question}\n${block.options.join("\n")}\n${block.explanation}`;
    case "scene": {
      const s = block.scene;
      const steps = [...s.steps, ...(s.branches ?? []).flatMap((b) => b.steps)];
      return [s.title, ...s.actors.map((a) => `${a.label} ${a.note ?? ""}`), ...steps.map((st) => `${st.label}\n${st.payload ?? ""}\n${st.narration}`)].join("\n");
    }
  }
}

/** Text without markdown marks, citations or spacing differences, so a quote from the page matches its source. */
export function normalize(text: string): string {
  return text
    .replace(/\[(?:[seu]\d{1,5})\]/gi, "")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/[*_`#>[\]]/g, "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?)])/g, "$1")
    .trim()
    .toLowerCase();
}

/** A short name for a block, as the reader would point at it. */
export function blockLabel(block: schema.Block): string {
  const cut = (s: string) => {
    const t = s.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim();
    return t.length > 60 ? `${t.slice(0, 57)}…` : t;
  };
  switch (block.type) {
    case "markdown": {
      const heading = /^#{1,6}\s+(.+)$/m.exec(block.md);
      return cut(heading?.[1] ?? block.md);
    }
    case "callout":
      return cut(block.title || block.md);
    case "code":
      return cut(block.caption || block.ref?.file || "Code");
    case "quiz":
      return cut(block.question);
    case "scene":
      return cut(`Diagram: ${block.scene.title}`);
  }
}

/**
 * Saves a chapter as it is now, so the change about to be made can be undone.
 *
 * @returns The new version, or undefined when the chapter does not exist.
 */
export function snapshot(b: schema.Book, chapterId: string, label: string): schema.Version | undefined {
  const chapter = b.chapters.find((c) => c.id === chapterId);
  if (!chapter) return undefined;
  const version: schema.Version = {
    id: `v-${crypto.randomBytes(5).toString("hex")}`,
    at: new Date().toISOString(),
    label,
    chapterId,
    title: chapter.title,
    blocks: structuredClone(chapter.blocks),
  };
  b.versions.push(version);
  if (b.versions.length > MAX_VERSIONS) b.versions.splice(0, b.versions.length - MAX_VERSIONS);
  return version;
}

/**
 * Puts a chapter back the way a version saved it. The state it replaces is
 * saved first, so restoring can be undone too. Notes on blocks that are gone
 * move to the nearest block that still has their words, or are flagged as changed.
 *
 * @throws Error when the version or its chapter no longer exists.
 */
export function restore(b: schema.Book, versionId: string): void {
  const version = b.versions.find((v) => v.id === versionId);
  if (!version) throw new Error("That version is no longer kept.");
  const chapter = b.chapters.find((c) => c.id === version.chapterId);
  if (!chapter) throw new Error("That chapter no longer exists.");
  if (b.revising.some((r) => r.chapterId === chapter.id && !r.error)) throw new Error("This chapter is being changed. Try again when it finishes.");
  snapshot(b, chapter.id, `Before going back to: ${version.label}`);
  const before = new Set(chapter.blocks.map((x) => x.id));
  chapter.blocks = structuredClone(version.blocks);
  chapter.title = version.title;
  const now = new Set(chapter.blocks.map((x) => x.id));
  reanchor(b, chapter, new Set([...before].filter((id) => !now.has(id))), chapter.blocks[0]?.id);
  refreshHashes(b, chapter);
}

/**
 * Keeps notes and questions attached after blocks were replaced or removed.
 * A note whose quoted words are still in the chapter moves to that block and
 * stays current; any other note moves to `fallbackId` and keeps its old hash,
 * so the page flags that its text changed.
 */
export function reanchor(b: schema.Book, chapter: schema.Chapter, ids: Set<string>, fallbackId?: string): void {
  if (!ids.size) return;
  const present = new Set(chapter.blocks.map((x) => x.id));
  const texts = chapter.blocks.map((x) => ({ block: x, text: normalize(textOf(x)) }));
  for (const n of b.notes) {
    if (n.anchor.chapterId !== chapter.id || !n.anchor.blockId || !ids.has(n.anchor.blockId)) continue;
    const quote = n.anchor.quote ? normalize(n.anchor.quote) : "";
    const home = quote ? texts.find((t) => t.text.includes(quote)) : undefined;
    if (home) {
      n.anchor.blockId = home.block.id;
      if (n.blockHash) n.blockHash = blocks.blockHash(home.block);
    } else {
      if (!present.has(n.anchor.blockId) && fallbackId) n.anchor.blockId = fallbackId;
      // A note made before hashes existed still has to show that its text changed.
      if (!n.blockHash) n.blockHash = "changed";
    }
  }
  for (const t of b.threads) {
    if (t.anchor.chapterId === chapter.id && t.anchor.blockId && ids.has(t.anchor.blockId) && !present.has(t.anchor.blockId) && fallbackId) t.anchor.blockId = fallbackId;
  }
  b.kept = b.kept.filter((id) => !ids.has(id) || present.has(id));
}

/** Marks notes as current again when the words they quote are still in their block. */
export function refreshHashes(b: schema.Book, chapter: schema.Chapter): void {
  for (const n of b.notes) {
    if (n.anchor.chapterId !== chapter.id || !n.anchor.blockId || !n.anchor.quote) continue;
    const block = chapter.blocks.find((x) => x.id === n.anchor.blockId);
    if (block && normalize(textOf(block)).includes(normalize(n.anchor.quote))) n.blockHash = blocks.blockHash(block);
  }
}

/**
 * The reader's own notes, marks and earlier questions, for the model to take
 * into account. Notes in `chapterId` come first; an empty book gives "".
 */
export function readerContext(b: schema.Book, chapterId?: string): string {
  const cut = (s: string) => (s.length > READER_LINE_CHARS ? `${s.slice(0, READER_LINE_CHARS - 1)}…` : s).replace(/\s+/g, " ");
  const notes = [...b.notes].sort((x, y) => Number(y.anchor.chapterId === chapterId) - Number(x.anchor.chapterId === chapterId));
  const lines: string[] = [];
  for (const n of notes) {
    const on = n.anchor.quote ? ` on "${cut(n.anchor.quote)}"` : "";
    if (n.kind === "note" && n.text.trim()) lines.push(`- Note${on}: ${cut(n.text)}`);
    else if (n.kind === "highlight" && n.anchor.quote) lines.push(`- Highlighted: "${cut(n.anchor.quote)}"`);
    else if (n.kind === "later" && !n.done) lines.push(`- Marked to come back to (not clear yet)${on}`);
    else if (n.kind === "card") lines.push(`- Wants to remember${on}${n.text ? `: ${cut(n.text)}` : ""}`);
  }
  for (const id of b.kept) {
    const block = b.chapters.flatMap((c) => c.blocks).find((x) => x.id === id);
    if (block) lines.push(`- Marked as good, keep it: ${blockLabel(block)}`);
  }
  const questions = b.threads
    .filter((t) => !t.parentId)
    .slice(-READER_QUESTIONS)
    .reverse()
    .map((t) => `- ${cut(t.question)}`);
  if (!lines.length && !questions.length) return "";
  let out = "";
  if (lines.length) out += `THE READER'S OWN NOTES AND MARKS in this book (build on them: clear up what they marked as unclear, keep what they liked, and say so when you correct something they noted):\n${lines.join("\n")}\n`;
  if (questions.length) out += `QUESTIONS THEY ASKED BEFORE (do not repeat those answers; build on them):\n${questions.join("\n")}\n`;
  return out.length > READER_CONTEXT_CHARS ? `${out.slice(0, READER_CONTEXT_CHARS - 1)}…` : out;
}
