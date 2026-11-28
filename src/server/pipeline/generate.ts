/**
 * The book engine: research a topic, text or repository into a plan, write the
 * chapters in parallel, check every block, and answer follow-up questions.
 */
import * as z from "zod";
import * as jsonExtract from "../jsonExtract";
import * as providers from "../providers/index";
import * as types from "../providers/types";
import * as store from "../store";
import * as schema from "../../shared/schema";
import * as blocks from "./blocks";
import * as prompts from "./prompts";
import * as repoContext from "./repoContext";

/** Chapters written at once: faster books without tripping provider rate limits. */
export const CHAPTER_CONCURRENCY = 3;
/** Rewrites asked for when a reply breaks the rules; past this the good blocks are kept. */
export const MAX_REPAIR_ROUNDS = 2;
/** Progress lines kept on a book; older ones are dropped. */
export const MAX_PROGRESS_LINES = 300;
/** Characters of the reader's pasted text sent to the model (about 30k tokens). */
export const MAX_MATERIAL_CHARS = 120_000;
/** Characters of an earlier answer included when a follow-up continues a thread. */
export const THREAD_ANSWER_CHARS = 1200;

const running = new Map<string, AbortController>();

/** Whether a book is being generated in this process. */
export function isRunning(bookId: string): boolean {
  return running.has(bookId);
}

/** Stops a running generation. */
export function cancel(bookId: string): boolean {
  const c = running.get(bookId);
  c?.abort();
  return Boolean(c);
}

const Plan = z.object({
  title: z.string().min(1),
  subtitle: z.string().default(""),
  sources: z
    .array(
      z.object({
        id: z.coerce.string(),
        title: z.coerce.string(),
        url: z.string().optional().nullable(),
        publisher: z.string().optional().nullable(),
        excerpt: z.string().optional().nullable(),
        kind: z.string().optional().nullable(),
      }),
    )
    .default([]),
  glossary: z.array(schema.Term).default([]),
  chapters: z
    .array(
      z.object({
        title: z.string().min(1),
        goal: z.string().default(""),
        points: z.array(z.coerce.string()).default([]),
        scenes: z.array(z.coerce.string()).default([]),
        sourceIds: z.array(z.coerce.string()).default([]),
        files: z.array(z.coerce.string()).default([]),
      }),
    )
    .min(1),
});
type Plan = z.infer<typeof Plan>;

const ChapterReply = z.object({ summary: z.string().default(""), blocks: z.unknown() });
const AskReply = z.object({ blocks: z.unknown(), followUps: z.array(z.coerce.string()).default([]) });

interface JsonCall<T> {
  provider: types.Provider;
  prompt: string;
  tools?: types.ToolAccess;
  signal?: AbortSignal;
  onActivity?: (text: string) => void;
  /** Turns parsed JSON into a value, or lists what is wrong with it. */
  check: (value: unknown) => { value?: T; fatal: string[] };
}

/**
 * Calls the model for a JSON reply and asks it to fix rule breaks, up to MAX_REPAIR_ROUNDS times.
 *
 * @returns The best value seen (it may still carry non-fatal problems) and the total cost.
 * @throws ProviderError when no usable value came back at all.
 */
export async function callJson<T>(call: JsonCall<T>): Promise<{ value: T; costUsd: number }> {
  let cost = 0;
  let prompt = call.prompt;
  let best: T | undefined;
  let lastProblem = "";
  for (let round = 0; round <= MAX_REPAIR_ROUNDS; round++) {
    const res = await call.provider.complete({
      system: prompts.SYSTEM,
      prompt,
      // Repairs only reshape the answer; no need to research again.
      tools: round === 0 ? call.tools : call.tools?.repoRoot ? { repoRoot: call.tools.repoRoot } : undefined,
      signal: call.signal,
      onActivity: call.onActivity,
    });
    cost += res.costUsd;
    let problems: string[];
    try {
      const checked = call.check(jsonExtract.extractJson(res.text));
      if (checked.value !== undefined) best = checked.value;
      problems = checked.fatal;
    } catch (e) {
      problems = [(e as Error).message];
    }
    if (problems.length === 0 && best !== undefined) return { value: best, costUsd: cost };
    lastProblem = problems[0] ?? "unknown problem";
    if (call.signal?.aborted) break;
    call.onActivity?.(`Fixing: ${lastProblem.slice(0, 90)}`);
    prompt = prompts.repairPrompt(call.prompt, res.text, problems);
  }
  if (best !== undefined) return { value: best, costUsd: cost };
  throw new types.ProviderError(`the model's reply could not be used: ${lastProblem}`);
}

function now(): string {
  return new Date().toISOString();
}

function log(bookId: string, text: string): void {
  store.update(bookId, (b) => {
    b.progress.push({ at: now(), text });
    if (b.progress.length > MAX_PROGRESS_LINES) b.progress.splice(0, b.progress.length - MAX_PROGRESS_LINES);
  });
}

export interface NewBook {
  mode: schema.BookMode;
  prompt: string;
  material?: string;
  repoRoot?: string;
  level: schema.Level;
  knows?: string;
  language?: string;
  length?: prompts.Length;
  web?: boolean;
  provider?: string;
}

/**
 * Creates a book and starts writing it in the background.
 *
 * @returns The new book (status "researching"); progress arrives through store listeners.
 * @throws Error on empty input, a missing repository folder, or no available provider.
 */
export async function createBook(input: NewBook): Promise<schema.Book> {
  const promptText = input.prompt.trim();
  if (input.mode === "topic" && !promptText) throw new Error("Say what you want to understand.");
  if (input.mode === "text" && !input.material?.trim()) throw new Error("Paste the text to learn from.");
  if (input.mode === "repo" && !input.repoRoot?.trim()) throw new Error("Give the path of a repository folder.");
  const provider = await providers.pick(input.provider);
  let repo: schema.Book["repo"];
  if (input.mode === "repo") {
    const ctx = repoContext.scan(input.repoRoot!);
    repo = { root: input.repoRoot!, name: ctx.name, head: ctx.head };
  }
  const material = input.material?.trim().slice(0, MAX_MATERIAL_CHARS);
  const book = store.save({
    id: blocks.newId("book"),
    schemaVersion: 1,
    title: input.mode === "repo" ? repo!.name : promptText.slice(0, 80) || "Untitled",
    subtitle: "",
    mode: input.mode,
    prompt: promptText,
    level: input.level,
    knows: input.knows?.trim() ?? "",
    language: prompts.resolveLanguage(input.language, `${promptText} ${input.knows ?? ""}`),
    length: input.length ?? "standard",
    web: input.mode === "repo" ? false : (input.web ?? true) && provider.webSearch,
    material,
    provider: provider.id,
    repo,
    status: "researching",
    progress: [{ at: now(), text: `Started with ${provider.label}` }],
    sources: material ? [{ id: "u1", title: "Your text", kind: "user", excerpt: material.slice(0, 400) }] : [],
    glossary: [],
    chapters: [],
    notes: [],
    threads: [],
    costUsd: 0,
    createdAt: now(),
    updatedAt: now(),
  });
  void run(book.id, provider);
  return book;
}

/**
 * Resumes a book: re-plans when it has no chapters, else rewrites chapters that failed or never finished.
 *
 * @throws Error when the book does not exist or is already being written.
 */
export async function retry(bookId: string): Promise<schema.Book> {
  if (running.has(bookId)) throw new Error("This book is already being written.");
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  const provider = await providers.pick(book.provider);
  const next = store.update(bookId, (b) => {
    b.status = b.chapters.length ? "writing" : "researching";
    b.error = undefined;
    for (const ch of b.chapters) if (ch.status !== "done") ch.status = "pending";
  });
  void run(bookId, provider);
  return next;
}

async function run(bookId: string, provider: types.Provider): Promise<void> {
  const controller = new AbortController();
  running.set(bookId, controller);
  try {
    let book = store.get(bookId)!;
    if (book.chapters.length === 0) book = await research(book, provider, controller.signal);
    await writeChapters(book, provider, controller.signal);
    const done = store.get(bookId)!;
    const failed = done.chapters.filter((c) => c.status !== "done").length;
    store.update(bookId, (b) => {
      b.status = failed === done.chapters.length ? "error" : "ready";
      if (failed) b.error = `${failed} chapter(s) could not be written. Retry to try them again.`;
      b.progress.push({ at: now(), text: failed ? `Finished with ${failed} chapter(s) missing` : "Book ready" });
    });
  } catch (e) {
    const message = controller.signal.aborted ? "Stopped." : (e as Error).message;
    store.update(bookId, (b) => {
      b.status = "error";
      b.error = message;
      for (const ch of b.chapters) if (ch.status === "writing") ch.status = "error";
      b.progress.push({ at: now(), text: `Failed: ${message}` });
    });
  } finally {
    running.delete(bookId);
  }
}

function sourcesText(sources: schema.Source[], only?: string[]): string {
  const pick = only?.length ? sources.filter((s) => only.includes(s.id)) : sources;
  const list = pick.length ? pick : sources;
  return list
    .map((s) => `[${s.id}] ${s.title}${s.url ? ` <${s.url}>` : ""}${s.publisher ? ` (${s.publisher})` : ""}${s.excerpt ? `\n    ${s.excerpt.replace(/\s+/g, " ")}` : ""}`)
    .join("\n") || "(no sources; mark scene steps inferred)";
}

function sourceKind(kind: string | null | undefined, fallback: schema.Source["kind"]): schema.Source["kind"] {
  const parsed = schema.Source.shape.kind.safeParse(kind ?? fallback);
  return parsed.success ? parsed.data : fallback;
}

async function research(book: schema.Book, provider: types.Provider, signal: AbortSignal): Promise<schema.Book> {
  const onActivity = (t: string) => log(book.id, t);
  let prompt: string;
  if (book.mode === "repo") {
    onActivity("Scanning the repository, its history and agent sessions");
    const ctx = repoContext.scan(book.repo!.root);
    if (ctx.sessions.length) onActivity(`Found ${ctx.sessions.length} coding-agent session(s) in this repo`);
    prompt = prompts.repoResearchPrompt({
      request: book.prompt,
      repoName: ctx.name,
      context: repoContext.render(ctx),
      level: book.level,
      knows: book.knows,
      language: book.language,
      length: book.length,
    });
  } else {
    prompt = prompts.topicResearchPrompt({
      request: book.prompt || "the material below",
      userText: book.material,
      level: book.level,
      knows: book.knows,
      language: book.language,
      length: book.length,
      web: book.web,
    });
  }
  onActivity(book.mode === "repo" ? "Reading the code" : book.web ? "Researching sources" : "Planning the book");
  const { value: plan, costUsd } = await callJson<Plan>({
    provider,
    prompt,
    tools: { web: book.web, repoRoot: book.repo?.root },
    signal,
    onActivity,
    check: (raw) => {
      const p = Plan.safeParse(raw);
      return p.success ? { value: p.data, fatal: [] } : { fatal: [`the plan is invalid: ${p.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`] };
    },
  });
  return store.update(book.id, (b) => applyPlan(b, plan, costUsd));
}

/** Copies a research plan onto a book: title, unique sources, glossary and pending chapters. */
export function applyPlan(b: schema.Book, plan: Plan, costUsd: number): schema.Book {
  const fallbackKind: schema.Source["kind"] = b.mode === "repo" ? "code" : "web";
  const seen = new Set(b.sources.map((s) => s.id));
  for (const s of plan.sources) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    b.sources.push({
      id: s.id,
      title: s.title,
      url: s.url ?? undefined,
      publisher: s.publisher ?? undefined,
      excerpt: s.excerpt ?? undefined,
      kind: sourceKind(s.kind, fallbackKind),
    });
  }
  b.title = plan.title;
  b.subtitle = plan.subtitle;
  b.glossary = plan.glossary;
  b.chapters = plan.chapters.map((c) => ({
    id: blocks.newId("ch"),
    title: c.title,
    goal: c.goal,
    plan: [
      `Title: ${c.title}`,
      `Goal: ${c.goal}`,
      c.points.length ? `Key points:\n${c.points.map((p) => `- ${p}`).join("\n")}` : "",
      c.scenes.length ? `Scenes to draw:\n${c.scenes.map((p) => `- ${p}`).join("\n")}` : "",
      c.files.length ? `Files to read: ${c.files.join(", ")}` : "",
      c.sourceIds.length ? `Main sources: ${c.sourceIds.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    status: "pending",
    blocks: [],
  }));
  b.status = "writing";
  b.costUsd += costUsd;
  b.progress.push({ at: now(), text: `Planned ${b.chapters.length} chapters from ${b.sources.length} sources` });
  return b;
}

async function writeChapters(book: schema.Book, provider: types.Provider, signal: AbortSignal): Promise<void> {
  const todo = book.chapters.filter((c) => c.status !== "done");
  const outline = book.chapters.map((c, i) => `${i + 1}. ${c.title}: ${c.goal ?? ""}`).join("\n");
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length && !signal.aborted) {
      const chapter = todo[next++]!;
      await writeChapter(book, chapter, outline, provider, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CHAPTER_CONCURRENCY, todo.length) }, worker));
}

async function writeChapter(
  book: schema.Book,
  chapter: schema.Chapter,
  outline: string,
  provider: types.Provider,
  signal: AbortSignal,
): Promise<void> {
  const index = book.chapters.findIndex((c) => c.id === chapter.id);
  const setChapter = (change: (c: schema.Chapter) => void) =>
    store.update(book.id, (b) => {
      const c = b.chapters.find((x) => x.id === chapter.id);
      if (c) change(c);
    });
  setChapter((c) => {
    c.status = "writing";
    c.error = undefined;
  });
  log(book.id, `Writing chapter ${index + 1}: ${chapter.title}`);
  const ctx: blocks.BlockContext = { sourceIds: new Set(book.sources.map((s) => s.id)), repoRoot: book.repo?.root };
  const mainSources = /Main sources: (.*)/.exec(chapter.plan ?? "")?.[1]?.split(/,\s*/);
  try {
    const material = book.material ? `\n\nTHE READER'S TEXT [u1]:\n${book.material}` : "";
    const { value, costUsd } = await callJson<{ summary: string; blocks: schema.Block[] }>({
      provider,
      prompt: prompts.chapterPrompt({
        bookTitle: book.title,
        plan: outline,
        chapterIndex: index,
        chapterCount: book.chapters.length,
        chapter: chapter.plan ?? chapter.title,
        sources: sourcesText(book.sources, mainSources) + material,
        level: book.level,
        knows: book.knows,
        language: book.language,
        repo: book.mode === "repo",
      }),
      tools: { repoRoot: book.repo?.root },
      signal,
      onActivity: (t) => log(book.id, `Ch ${index + 1} · ${t}`),
      check: (raw) => {
        const reply = ChapterReply.safeParse(raw);
        if (!reply.success) return { fatal: ['reply must be {"summary": "...", "blocks": [...]}'] };
        const n = blocks.normalizeBlocks(reply.data.blocks, ctx);
        const fatal = [...n.fatal];
        if (!n.blocks.some((b) => b.type === "scene")) fatal.push("the chapter needs at least one valid scene block");
        return { value: n.blocks.length ? { summary: reply.data.summary, blocks: n.blocks } : undefined, fatal };
      },
    });
    store.update(book.id, (b) => {
      const c = b.chapters.find((x) => x.id === chapter.id);
      if (c) {
        c.status = "done";
        c.summary = value.summary;
        c.blocks = value.blocks;
      }
      b.costUsd += costUsd;
    });
    log(book.id, `Chapter ${index + 1} done`);
  } catch (e) {
    setChapter((c) => {
      c.status = "error";
      c.error = (e as Error).message;
    });
    log(book.id, `Chapter ${index + 1} failed: ${(e as Error).message}`);
  }
}

/** A block as plain text, so the model sees what the reader is looking at. */
export function blockText(block: schema.Block, stepId?: string): string {
  switch (block.type) {
    case "markdown":
      return block.md;
    case "callout":
      return `${block.title ?? ""}\n${block.md}`;
    case "code":
      return `${block.ref ? `${block.ref.file}:${block.ref.startLine}-${block.ref.endLine}\n` : ""}${block.code}`;
    case "quiz":
      return `Quiz: ${block.question}\n${block.options.map((o, i) => `${i === block.answer ? "*" : "-"} ${o}`).join("\n")}\n${block.explanation}`;
    case "scene": {
      const s = block.scene;
      const actors = s.actors.map((a) => `${a.id} (${a.label}, ${a.kind})`).join(", ");
      const steps = [...s.steps, ...(s.branches ?? []).flatMap((b) => b.steps)]
        .map((st) => `${st.id === stepId ? ">>> " : ""}${st.id}: ${st.from} -> ${st.to} "${st.label}"${st.payload ? ` [${st.payload}]` : ""}: ${st.narration}`)
        .join("\n");
      return `Scene "${s.title}". Actors: ${actors}\n${steps}${stepId ? "\n(The reader is on the step marked >>>.)" : ""}`;
    }
  }
}

function threadChain(book: schema.Book, parentId: string | null): schema.Thread[] {
  const chain: schema.Thread[] = [];
  let id = parentId;
  while (id) {
    const t = book.threads.find((x) => x.id === id);
    if (!t) break;
    chain.unshift(t);
    id = t.parentId;
  }
  return chain;
}

export interface AskInput {
  anchor: schema.Anchor;
  question: string;
  action: schema.AskAction;
  parentId?: string | null;
}

/**
 * Starts answering a follow-up question anchored in a book.
 *
 * @returns The book with the new thread (status "thinking"); the answer arrives through store listeners.
 * @throws Error when the book or chapter does not exist, or the question is empty for a custom ask.
 */
export async function ask(bookId: string, input: AskInput): Promise<{ book: schema.Book; threadId: string }> {
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  const chapter = book.chapters.find((c) => c.id === input.anchor.chapterId);
  if (!chapter) throw new Error("That chapter does not exist.");
  const question = input.question.trim() || defaultQuestion(input.action);
  if (!question) throw new Error("Type a question.");
  const provider = await providers.pick(book.provider);
  const threadId = blocks.newId("t");
  const saved = store.update(bookId, (b) => {
    b.threads.push({
      id: threadId,
      parentId: input.parentId ?? null,
      anchor: input.anchor,
      question,
      action: input.action,
      status: "thinking",
      answer: [],
      followUps: [],
      createdAt: now(),
    });
  });
  void answer(book, chapter, threadId, { ...input, question }, provider);
  return { book: saved, threadId };
}

/** Longest card question and answer kept from the model, in characters. */
const CARD_FRONT_CHARS = 200;
const CARD_BACK_CHARS = 600;

/**
 * Writes a recall question and answer for a card note in the background, so a
 * card tests understanding instead of showing the same text on both sides.
 * The card works without it; failures only leave it as the plain quote.
 */
export async function writeCard(bookId: string, noteId: string): Promise<void> {
  const book = store.get(bookId);
  const note = book?.notes.find((n) => n.id === noteId);
  if (!book || !note || note.kind !== "card") return;
  const chapter = book.chapters.find((c) => c.id === note.anchor.chapterId);
  const block = chapter?.blocks.find((b) => b.id === note.anchor.blockId);
  if (!chapter || !block) return;
  try {
    const provider = await providers.pick(book.provider);
    const { value, costUsd } = await callJson<{ front: string; back: string }>({
      provider,
      prompt: prompts.cardPrompt({
        bookTitle: book.title,
        chapterTitle: chapter.title,
        context: blockText(block, note.anchor.stepId),
        quote: note.anchor.quote,
        ownQuestion: note.text.trim(),
        level: book.level,
        language: book.language,
      }),
      check: (raw) => {
        const r = raw as { front?: unknown; back?: unknown };
        const front = typeof r?.front === "string" ? r.front.trim() : "";
        const back = typeof r?.back === "string" ? r.back.trim() : "";
        return front && back ? { value: { front, back }, fatal: [] } : { fatal: ['Return {"front":"...","back":"..."} with both filled.'] };
      },
    });
    store.update(bookId, (b) => {
      const n = b.notes.find((x) => x.id === noteId);
      if (n) {
        n.front = value.front.slice(0, CARD_FRONT_CHARS);
        n.back = value.back.slice(0, CARD_BACK_CHARS);
      }
      b.costUsd += costUsd;
    });
  } catch {
    // The plain card still works.
  }
}

function defaultQuestion(action: schema.AskAction): string {
  const text: Record<schema.AskAction, string> = {
    custom: "",
    simpler: "Explain this more simply.",
    example: "Show me a concrete example.",
    draw: "Draw this for me.",
    deeper: "Go deeper: how does this really work?",
    why: "Why is it done this way?",
  };
  return text[action];
}

async function answer(
  book: schema.Book,
  chapter: schema.Chapter,
  threadId: string,
  input: AskInput,
  provider: types.Provider,
): Promise<void> {
  const block = chapter.blocks.find((b) => b.id === input.anchor.blockId);
  const context = block ? blockText(block, input.anchor.stepId) : `Chapter summary: ${chapter.summary ?? chapter.goal ?? chapter.title}`;
  const history = threadChain(book, input.parentId ?? null)
    .map((t) => `Q: ${t.question}\nA: ${t.answer.map((b) => blockText(b)).join("\n").slice(0, THREAD_ANSWER_CHARS)}`)
    .join("\n\n");
  const ctx: blocks.BlockContext = { sourceIds: new Set(book.sources.map((s) => s.id)), repoRoot: book.repo?.root };
  const setThread = (change: (t: schema.Thread) => void, cost = 0) =>
    store.update(book.id, (b) => {
      const t = b.threads.find((x) => x.id === threadId);
      if (t) change(t);
      b.costUsd += cost;
    });
  try {
    const { value, costUsd } = await callJson<{ blocks: schema.Block[]; followUps: string[] }>({
      provider,
      prompt: prompts.askPrompt({
        bookTitle: book.title,
        chapterTitle: chapter.title,
        context,
        quote: input.anchor.quote,
        history,
        question: input.question,
        action: input.action,
        sources: sourcesText(book.sources),
        level: book.level,
        knows: book.knows,
        language: prompts.detectLanguage(input.question) ?? book.language,
        repo: book.mode === "repo",
      }),
      tools: { web: book.web && input.action === "deeper", repoRoot: book.repo?.root },
      check: (raw) => {
        const reply = AskReply.safeParse(raw);
        if (!reply.success) return { fatal: ['reply must be {"blocks": [...], "followUps": [...]}'] };
        const n = blocks.normalizeBlocks(reply.data.blocks, ctx);
        const fatal = [...n.fatal];
        if (input.action === "draw" && !n.blocks.some((b) => b.type === "scene")) fatal.push("this answer must include a valid scene block");
        return { value: n.blocks.length ? { blocks: n.blocks, followUps: reply.data.followUps.slice(0, 3) } : undefined, fatal };
      },
    });
    setThread((t) => {
      t.status = "done";
      t.answer = value.blocks;
      t.followUps = value.followUps;
    }, costUsd);
  } catch (e) {
    setThread((t) => {
      t.status = "error";
      t.error = (e as Error).message;
    });
  }
}

/**
 * Puts a thread's answer into the chapter, right after the block it was asked about.
 *
 * @throws Error when the thread does not exist, has no answer, or was merged already.
 */
export function mergeThread(bookId: string, threadId: string): schema.Book {
  return store.update(bookId, (b) => {
    const t = b.threads.find((x) => x.id === threadId);
    if (!t || t.status !== "done" || t.answer.length === 0) throw new Error("Only a finished answer can be added to the book.");
    if (t.mergedAt) throw new Error("This answer is already in the book.");
    const chapter = b.chapters.find((c) => c.id === t.anchor.chapterId);
    if (!chapter) throw new Error("That chapter no longer exists.");
    const at = chapter.blocks.findIndex((x) => x.id === t.anchor.blockId);
    const inserted: schema.Block[] = [
      { id: blocks.newId("callout"), type: "callout", tone: "tip", title: t.question, md: "_Added from your question._" },
      ...t.answer.map((x) => ({ ...x, id: blocks.newId(x.type) })),
    ];
    chapter.blocks.splice(at >= 0 ? at + 1 : chapter.blocks.length, 0, ...inserted);
    t.mergedAt = now();
  });
}
