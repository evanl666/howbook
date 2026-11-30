/**
 * Changing a finished book by hand or with a model: one part at a time, a whole
 * chapter keeping what the reader liked, or a direct edit. Every change saves
 * the chapter first (see history.ts), so it can be undone.
 */
import * as z from "zod";
import * as providers from "../providers/index";
import * as store from "../store";
import * as schema from "../../shared/schema";
import * as blocks from "./blocks";
import * as generate from "./generate";
import * as history from "./history";
import * as prompts from "./prompts";

/** Characters of each neighbouring block shown around the part being changed: enough to match tone, not to rewrite it. */
const OUTLINE_BLOCK_CHARS = 300;
/** Session transcript sent when changing a walkthrough: as much as a follow-up question gets. */
const REFINE_TRANSCRIPT_CHARS = generate.ASK_TRANSCRIPT_CHARS;
/** Longest summary line kept from the model. */
const SUMMARY_CHARS = 240;

/** What each change is called in the history, in the reader's words. */
export const ACTION_LABEL: Record<schema.RefineAction, string> = {
  expand: "Expanded",
  simpler: "Made simpler",
  example: "Added an example",
  diagram: "Added a diagram",
  fix: "Fixed",
  custom: "Changed",
};

/** Actions that add new blocks after the part instead of replacing it. */
const INSERTS: ReadonlySet<schema.RefineAction> = new Set(["example", "diagram"]);

const RefineReply = z.object({ blocks: z.array(z.unknown()), summary: z.coerce.string().default("") });

/** Changes running now, by part, so the reader can stop one. */
const controllers = new Map<string, AbortController>();
const keyOf = (bookId: string, chapterId: string, blockId?: string) => `${bookId}:${chapterId}:${blockId ?? ""}`;

export interface RefineInput {
  chapterId: string;
  blockId: string;
  action: schema.RefineAction;
  instruction?: string;
  /** Words the reader selected in the block, to focus the change. */
  quote?: string;
  /** For a diagram: the step the reader is on. */
  stepId?: string;
  provider?: string;
}

function find(book: schema.Book, chapterId: string, blockId?: string): { chapter: schema.Chapter; block?: schema.Block; index: number } {
  const chapter = book.chapters.find((c) => c.id === chapterId);
  if (!chapter) throw new Error("That chapter no longer exists.");
  if (!blockId) return { chapter, index: -1 };
  const index = chapter.blocks.findIndex((b) => b.id === blockId);
  if (index < 0) throw new Error("That part of the book no longer exists.");
  return { chapter, block: chapter.blocks[index], index };
}

function assertFree(book: schema.Book, chapterId: string, blockId?: string): void {
  if (generate.isRunning(book.id)) throw new Error("This book is still being written. Try again when it finishes.");
  const busy = book.revising.find((r) => !r.error && r.chapterId === chapterId && (!r.blockId || !blockId || r.blockId === blockId));
  if (busy) throw new Error(`Already working on it: ${busy.label}.`);
}

function outline(chapter: schema.Chapter, focusId?: string): string {
  return chapter.blocks
    .map((b) => {
      const text = generate.blockText(b).replace(/\s+/g, " ");
      if (b.id === focusId) return `>>> [the part to change: ${history.blockLabel(b)}]`;
      return `- ${b.type}: ${text.length > OUTLINE_BLOCK_CHARS ? `${text.slice(0, OUTLINE_BLOCK_CHARS)}…` : text}`;
    })
    .join("\n");
}

function sourcesFor(book: schema.Book): string {
  return generate.sourcesText(book.sources) + (book.session ? `\n\nSESSION TRANSCRIPT:\n${generate.transcript(book, REFINE_TRANSCRIPT_CHARS)}` : "");
}

/** Removes the "working on it" line for a part, or records why it failed. */
function settle(b: schema.Book, chapterId: string, blockId: string | undefined, error?: string): void {
  const i = b.revising.findIndex((r) => r.chapterId === chapterId && r.blockId === blockId);
  if (i < 0) return;
  if (error) b.revising[i] = { ...b.revising[i]!, error };
  else b.revising.splice(i, 1);
}

function start(bookId: string, chapterId: string, blockId: string | undefined, label: string, request: schema.RevisingRequest): { book: schema.Book; signal: AbortSignal } {
  const controller = new AbortController();
  controllers.set(keyOf(bookId, chapterId, blockId), controller);
  const book = store.update(bookId, (b) => {
    b.revising = b.revising.filter((r) => !(r.chapterId === chapterId && r.blockId === blockId));
    b.revising.push({ chapterId, blockId, label, at: generate.now(), request });
    b.progress.push({ at: generate.now(), text: label });
  });
  return { book, signal: controller.signal };
}

/** Records how a background change ended: stopped by the reader (the line goes), or failed (the reason stays, with Retry). */
function fail(bookId: string, chapterId: string, blockId: string | undefined, signal: AbortSignal, e: unknown): void {
  store.update(bookId, (b) => {
    if (signal.aborted) {
      settle(b, chapterId, blockId);
      b.progress.push({ at: generate.now(), text: "Stopped" });
    } else {
      settle(b, chapterId, blockId, (e as Error).message);
      b.progress.push({ at: generate.now(), text: `Failed: ${(e as Error).message}` });
    }
  });
}

/**
 * Changes one part of a book with a model: expand, simplify, fix, or change it
 * as asked (the part is replaced), or add an example or a diagram after it.
 * Everything else stays as it is. Runs in the background; the book shows the
 * part as being revised until the change or its error arrives.
 *
 * @returns The book with the part marked as being revised.
 * @throws Error when the part does not exist, is busy, a custom change has no instruction, or no provider is available.
 */
export async function refineBlock(bookId: string, input: RefineInput): Promise<schema.Book> {
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  const { chapter, block } = find(book, input.chapterId, input.blockId);
  const instruction = input.instruction?.trim() ?? "";
  if (input.action === "custom" && !instruction) throw new Error("Say what to change.");
  assertFree(book, chapter.id, block!.id);
  const provider = await providers.pick(input.provider || book.provider || undefined);
  const label = `${ACTION_LABEL[input.action]}: ${history.blockLabel(block!)}`;
  const request: schema.RevisingRequest = { kind: "block", action: input.action, instruction: instruction || undefined, quote: input.quote, stepId: input.stepId, provider: input.provider };
  const { book: started, signal } = start(bookId, chapter.id, block!.id, label, request);
  const ctx: blocks.BlockContext = { sourceIds: generate.citable(book), repoRoot: book.repo?.root };
  void (async () => {
    try {
      const { value, costUsd } = await generate.callJson<{ blocks: schema.Block[]; summary: string }>({
        provider,
        signal,
        prompt: prompts.refineBlockPrompt({
          bookTitle: book.title,
          chapterTitle: chapter.title,
          outline: outline(chapter, block!.id),
          target: generate.blockText(block!, input.stepId),
          quote: input.quote,
          action: input.action,
          instruction,
          sources: sourcesFor(book),
          reader: history.readerContext(book, chapter.id),
          level: book.level,
          knows: book.knows,
          language: prompts.detectLanguage(instruction) ?? book.language,
          repo: Boolean(book.repo),
          session: book.session ? generate.agentLabel(book) : undefined,
        }),
        tools: { web: book.web && (input.action === "fix" || input.action === "expand"), repoRoot: book.repo?.root },
        check: (raw) => {
          const reply = RefineReply.safeParse(raw);
          if (!reply.success) return { fatal: [blocks.shapeProblem('{"blocks": [...], "summary": "..."}', reply.error)] };
          const n = blocks.normalizeBlocks(reply.data.blocks, ctx);
          const fatal = [...n.fatal];
          if (!n.blocks.length) fatal.push("return at least one block");
          // Without these a diagram would quietly turn into plain text: never use such a reply, even as the last resort.
          const broken: string[] = [];
          if (input.action === "diagram" && !n.blocks.some((b) => b.type === "scene")) broken.push("this answer must include a valid scene block");
          if (block!.type === "scene" && !INSERTS.has(input.action) && !n.blocks.some((b) => b.type === "scene")) broken.push("the part is a diagram: return the changed scene");
          fatal.push(...broken);
          return { value: n.blocks.length && !broken.length ? { blocks: n.blocks, summary: reply.data.summary.trim().slice(0, SUMMARY_CHARS) } : undefined, fatal };
        },
      });
      store.update(bookId, (b) => {
        settle(b, chapter.id, block!.id);
        const { chapter: ch, index } = find(b, chapter.id, block!.id);
        const version = history.snapshot(b, ch.id, label)!;
        version.summary = value.summary || undefined;
        const fresh = value.blocks.map((x) => ({ ...x, id: blocks.newId(x.type) }) as schema.Block);
        const now = ch.blocks[index]!;
        if (INSERTS.has(input.action)) {
          ch.blocks.splice(index + 1, 0, ...fresh);
          history.recordChange(version, ch, [], fresh.map((x) => x.id), now.id);
        } else {
          // The first new block takes the old id, so questions asked about the part stay with it.
          fresh[0] = { ...fresh[0]!, id: block!.id } as schema.Block;
          ch.blocks.splice(index, 1, ...fresh);
          b.kept = b.kept.filter((id) => id !== block!.id);
          history.recordChange(version, ch, [now], fresh.map((x) => x.id), index > 0 ? ch.blocks[index - 1]!.id : null);
          history.reanchor(b, ch, new Set([block!.id]), block!.id);
        }
        generate.keepCitedSteps(b, fresh);
        b.costUsd += costUsd;
        b.progress.push({ at: generate.now(), text: value.summary ? `Done: ${value.summary}` : "Done" });
      });
    } catch (e) {
      fail(bookId, chapter.id, block!.id, signal, e);
    } finally {
      controllers.delete(keyOf(bookId, chapter.id, block!.id));
    }
  })();
  return started;
}

/**
 * Rewrites a chapter by an instruction. Blocks the reader kept stay word for
 * word, and blocks the model does not need to change keep their ids, so notes
 * on them stay attached.
 *
 * @throws Error on an empty instruction, a missing or busy chapter, or no provider.
 */
export async function reviseChapter(bookId: string, chapterId: string, instruction: string, opts: { provider?: string } = {}): Promise<schema.Book> {
  const text = instruction.trim();
  if (!text) throw new Error("Say what to change.");
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  const { chapter } = find(book, chapterId);
  if (chapter.status !== "done") throw new Error("This chapter is not written yet.");
  assertFree(book, chapterId);
  const provider = await providers.pick(opts.provider || book.provider || undefined);
  const label = `Revised the chapter: ${text.length > 60 ? `${text.slice(0, 57)}…` : text}`;
  const { book: started, signal } = start(bookId, chapterId, undefined, label, { kind: "chapter", instruction: text, provider: opts.provider });
  const ctx: blocks.BlockContext = { sourceIds: generate.citable(book), repoRoot: book.repo?.root };
  const original = new Map(chapter.blocks.map((b) => [b.id, b]));
  const kept = book.kept.filter((id) => original.has(id));
  void (async () => {
    try {
      const { value, costUsd } = await generate.callJson<{ blocks: schema.Block[]; summary: string }>({
        provider,
        signal,
        prompt: prompts.reviseChapterPrompt({
          bookTitle: book.title,
          chapterTitle: chapter.title,
          blocks: chapter.blocks.map((b) => `[${b.id}] ${b.type}${kept.includes(b.id) ? " (KEPT)" : ""}:\n${generate.blockText(b)}`).join("\n\n"),
          kept,
          instruction: text,
          sources: sourcesFor(book),
          reader: history.readerContext(book, chapterId),
          level: book.level,
          knows: book.knows,
          language: prompts.detectLanguage(text) ?? book.language,
          repo: Boolean(book.repo),
          session: book.session ? generate.agentLabel(book) : undefined,
        }),
        tools: { web: book.web, repoRoot: book.repo?.root },
        check: (raw) => {
          const reply = RefineReply.safeParse(raw);
          if (!reply.success) return { fatal: [blocks.shapeProblem('{"blocks": [...], "summary": "..."}', reply.error)] };
          const out: schema.Block[] = [];
          const fatal: string[] = [];
          for (const item of reply.data.blocks) {
            const keep = (item as { keep?: unknown })?.keep;
            if (typeof keep === "string") {
              const b = original.get(keep);
              if (b && !out.includes(b)) out.push(b);
              else if (!b) fatal.push(`there is no block "${keep}" to keep`);
              continue;
            }
            const n = blocks.normalizeBlocks([item], ctx);
            fatal.push(...n.fatal);
            out.push(...n.blocks.map((x) => ({ ...x, id: blocks.newId(x.type) }) as schema.Block));
          }
          const missing = kept.filter((id) => !out.some((b) => b.id === id));
          if (missing.length) fatal.push(`keep these blocks the reader marked as good, as {"keep":"<id>"}: ${missing.join(", ")}`);
          if (!out.length) fatal.push("return the chapter's blocks");
          // A rewrite that drops a part the reader kept is never used, even as the last resort.
          return { value: out.length && !missing.length ? { blocks: out, summary: reply.data.summary.trim().slice(0, SUMMARY_CHARS) } : undefined, fatal };
        },
      });
      store.update(bookId, (b) => {
        settle(b, chapterId, undefined);
        const { chapter: ch } = find(b, chapterId);
        const version = history.snapshot(b, chapterId, label)!;
        version.summary = value.summary || undefined;
        const before = ch.blocks.map((x) => x.id);
        ch.blocks = value.blocks;
        const now = new Set(ch.blocks.map((x) => x.id));
        history.reanchor(b, ch, new Set(before.filter((id) => !now.has(id))), ch.blocks[0]?.id);
        generate.keepCitedSteps(b, ch.blocks);
        b.costUsd += costUsd;
        b.progress.push({ at: generate.now(), text: value.summary ? `Done: ${value.summary}` : "Done" });
      });
    } catch (e) {
      fail(bookId, chapterId, undefined, signal, e);
    } finally {
      controllers.delete(keyOf(bookId, chapterId));
    }
  })();
  return started;
}

export interface EditInput {
  chapterId: string;
  blockId: string;
  md?: string;
  title?: string;
  code?: string;
  /** For a diagram: the step to change, with its new label and narration. */
  stepId?: string;
  label?: string;
  narration?: string;
  /** Hash of the block when the editor opened; a different hash now means it changed meanwhile. */
  baseHash?: string;
}

/** Thrown when a hand edit would overwrite a change made since the editor opened. */
export class StaleEditError extends Error {}

/**
 * Changes a block's text by hand: a paragraph or callout's markdown, a code
 * block's code, or one diagram step's label and narration.
 *
 * @throws Error when the part does not exist, is being changed, or the edit does not fit its type.
 */
export function editBlock(bookId: string, input: EditInput): schema.Book {
  return store.update(bookId, (b) => {
    const { chapter, block } = find(b, input.chapterId, input.blockId);
    assertFree(b, chapter.id, block!.id);
    const x = block!;
    if (input.baseHash && blocks.blockHash(x) !== input.baseHash)
      throw new StaleEditError("This part changed since you opened it (another tab or an AI change). Copy your text, then open it again.");
    const empty = (s: string | undefined) => s !== undefined && !s.trim();
    const before = structuredClone(x);
    const index = chapter.blocks.indexOf(x);
    const version = history.snapshot(b, chapter.id, `Edited: ${history.blockLabel(x)}`)!;
    if ((x.type === "markdown" || x.type === "callout") && input.md !== undefined) {
      if (empty(input.md)) throw new Error("A paragraph cannot be empty. Delete it instead.");
      x.md = input.md.trim();
      if (x.type === "callout" && input.title !== undefined) x.title = input.title.trim() || undefined;
    } else if (x.type === "code" && input.code !== undefined) {
      if (empty(input.code)) throw new Error("Code cannot be empty. Delete it instead.");
      x.code = input.code.replace(/\s+$/, "");
      // Edited code no longer matches the file lines it pointed at.
      x.ref = undefined;
    } else if (x.type === "scene" && input.stepId) {
      const step = [...x.scene.steps, ...(x.scene.branches ?? []).flatMap((br) => br.steps)].find((s) => s.id === input.stepId);
      if (!step) throw new Error("That step no longer exists.");
      if (input.label !== undefined && input.label.trim()) step.label = input.label.trim();
      if (input.narration !== undefined && input.narration.trim()) step.narration = input.narration.trim();
    } else {
      throw new Error("This part can only be changed with AI.");
    }
    history.recordChange(version, chapter, [before], [x.id], index > 0 ? chapter.blocks[index - 1]!.id : null);
    history.refreshHashes(b, chapter);
  });
}

/**
 * Removes a block. Notes on it move to the block before it and are flagged.
 *
 * @throws Error for the opening diagram, which can only be changed, or a part being changed.
 */
export function deleteBlock(bookId: string, chapterId: string, blockId: string): schema.Book {
  return store.update(bookId, (b) => {
    const { chapter, block, index } = find(b, chapterId, blockId);
    assertFree(b, chapterId, blockId);
    if (chapter.kind === "lead" && block!.type === "scene") throw new Error("The opening diagram can be changed but not deleted.");
    if (chapter.blocks.length === 1) throw new Error("This is the chapter's only part.");
    const version = history.snapshot(b, chapterId, `Deleted: ${history.blockLabel(block!)}`)!;
    chapter.blocks.splice(index, 1);
    history.recordChange(version, chapter, [block!], [], index > 0 ? chapter.blocks[index - 1]!.id : null);
    history.reanchor(b, chapter, new Set([blockId]), chapter.blocks[Math.max(0, index - 1)]!.id);
  });
}

/** Marks a block as good (chapter rewrites keep it word for word), or unmarks it. */
export function keepBlock(bookId: string, chapterId: string, blockId: string, kept: boolean): schema.Book {
  return store.update(bookId, (b) => {
    find(b, chapterId, blockId);
    b.kept = b.kept.filter((id) => id !== blockId);
    if (kept) b.kept.push(blockId);
  });
}

/** Clears a failed change's message from a part. */
export function dismiss(bookId: string, chapterId: string, blockId?: string): schema.Book {
  return store.update(bookId, (b) => {
    b.revising = b.revising.filter((r) => !(r.error && r.chapterId === chapterId && r.blockId === blockId));
  });
}

/**
 * Undoes a change, or redoes an undone one (see history.restore). Restoring is saved as a version too.
 *
 * @throws history.ChangedSinceError when the part changed again since and `whole` is not set.
 * @throws Error when the version is gone or the chapter is being changed.
 */
export function restore(bookId: string, versionId: string, opts: { whole?: boolean } = {}): schema.Book {
  return store.update(bookId, (b) => history.restore(b, versionId, opts));
}

/**
 * Stops a change that is still running. Its "working on it" line goes and the part stays as it was.
 *
 * @returns The book; a part with nothing running is left as it is.
 */
export function stop(bookId: string, chapterId: string, blockId?: string): schema.Book {
  const controller = controllers.get(keyOf(bookId, chapterId, blockId));
  if (controller) {
    controller.abort();
    return store.get(bookId)!;
  }
  // Nothing runs it (HowBook restarted while it ran): clear the line.
  return store.update(bookId, (b) => {
    b.revising = b.revising.filter((r) => !(!r.error && r.chapterId === chapterId && r.blockId === blockId));
  });
}

/**
 * Tries a failed or interrupted change again, with what was asked the first time.
 *
 * @throws Error when there is no failed change there, it was made before retries were kept, or the part is gone.
 */
export async function retry(bookId: string, chapterId: string, blockId?: string): Promise<schema.Book> {
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  const entry = book.revising.find((r) => r.error && r.chapterId === chapterId && r.blockId === blockId);
  if (!entry) throw new Error("There is nothing to try again here.");
  const req = entry.request;
  if (!req) throw new Error("This change was made before HowBook kept retries. Dismiss it and ask again.");
  if (req.kind === "chapter") return reviseChapter(bookId, chapterId, req.instruction ?? "", { provider: req.provider });
  if (!blockId) throw new Error("That part of the book no longer exists.");
  return refineBlock(bookId, { chapterId, blockId, action: req.action ?? "custom", instruction: req.instruction, quote: req.quote, stepId: req.stepId, provider: req.provider });
}
