/**
 * The book engine: research a topic, text or repository into a plan, write the
 * chapters in parallel, check every block, and answer follow-up questions.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as z from "zod";
import * as mermaid from "../../shared/mermaid";
import * as trace from "../../shared/trace";
import * as jsonExtract from "../jsonExtract";
import * as providers from "../providers/index";
import * as types from "../providers/types";
import * as pageTitles from "../pageTitles";
import * as store from "../store";
import * as schema from "../../shared/schema";
import * as blocks from "./blocks";
import * as history from "./history";
import * as prompts from "./prompts";
import * as repoContext from "./repoContext";
import * as sessionBook from "./sessionBook";
import * as scope from "./scope";
import * as titles from "./titles";
import * as sessions from "../sessions";
import * as inputs from "../inputs";
import * as os from "node:os";

/** Chapters written at once: faster books without tripping provider rate limits. */
export const CHAPTER_CONCURRENCY = 3;

/** Extra passes over chapters that failed: one more try rides out a slow or dropped call without looping on a real fault. */
export const CHAPTER_RETRY_PASSES = 1;

/** A call the provider stopped at the time limit (`cli.ts`): the reply was too long to finish. */
const TIMED_OUT = /took longer than/i;
/** A failure that another try right away cannot fix: the provider's usage limit or quota. */
const LASTING_FAILURE = /usage limit|rate limit|quota|hit your limit|billing/i;
/** Rewrites asked for when a reply breaks the rules; past this the good blocks are kept. */
export const MAX_REPAIR_ROUNDS = 2;
/** Progress lines kept on a book; older ones are dropped. */
export const MAX_PROGRESS_LINES = 300;
/** Characters of the reader's pasted text sent to the model (about 30k tokens). */
export const MAX_MATERIAL_CHARS = 120_000;
/** Characters of an earlier answer included when a follow-up continues a thread. */
export const THREAD_ANSWER_CHARS = 1200;
/** Session transcript sent with each chapter: three chapters are written at once, so less than the plan gets. */
export const CHAPTER_TRANSCRIPT_CHARS = 60_000;
/** Session transcript sent with a follow-up question: enough to find the moment asked about, quick to answer. */
export const ASK_TRANSCRIPT_CHARS = 40_000;
/** Characters of the request sent for a quick title: the gist is at the start. */
export const QUICK_TITLE_REQUEST_CHARS = 1500;
/** How long a quick title may take; a CLI starts in a few seconds, and past this the research's title comes soon anyway. */
export const QUICK_TITLE_TIMEOUT_MS = 90_000;
/**
 * How long the book waits for the model's reading of the request before going on with the
 * wording-based one: a CLI answers a short tool-less call in 5 to 20 seconds.
 */
export const INTENT_TIMEOUT_MS = 45_000;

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
        examples: z.array(z.coerce.string()).default([]),
      }),
    )
    .min(1),
  /** Fixed facts; models give them as text, a list of lines, or an object of key: value. */
  bible: z.unknown().optional(),
});
type Plan = z.infer<typeof Plan>;

/**
 * The plan's fixed facts as "key: value" lines, whatever shape the model gave them in.
 *
 * @param raw A string, a list of lines, or an object; anything else gives "".
 */
export function bibleText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw)) return raw.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n").trim();
  if (raw && typeof raw === "object") return Object.entries(raw).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
  return "";
}

/** The model's reading of a request (`prompts.intentPrompt`); every field is optional so a partial reply still helps. */
const IntentReply = z.object({
  title: z.unknown().optional(),
  book: z.boolean().optional().catch(undefined),
  broad: z.boolean().optional().catch(undefined),
  stepByStep: z.boolean().optional().catch(undefined),
  level: schema.Level.nullish().catch(undefined),
  chapters: z.coerce.number().int().min(scope.MIN_CHAPTERS).max(scope.MAX_CHAPTERS).nullish().catch(undefined),
  short: z.boolean().optional().catch(undefined),
  code: z.boolean().optional().catch(undefined),
  focus: z.string().optional().catch(undefined),
});
export type IntentReply = z.infer<typeof IntentReply>;

const LeadReply = z.object({
  title: z.string().min(1),
  intro: z.string().default(""),
  sources: z
    .array(z.object({ id: z.coerce.string(), title: z.coerce.string(), url: z.string().nullish(), publisher: z.string().nullish(), excerpt: z.string().nullish() }))
    .default([]),
  scene: z.unknown(),
  /** After the diagram of a quick book: what to take away and what it left out. */
  takeaway: z.string().nullish().catch(undefined),
});

const NarrateReply = z.object({
  title: z.string().optional(),
  intro: z.string().default(""),
  actors: z.array(z.object({ id: z.coerce.string(), note: z.string().optional() })).default([]),
  steps: z
    .array(z.object({ id: z.coerce.string(), narration: z.string().min(1), payload: z.string().nullish(), state: z.array(schema.StateChange).nullish() }))
    .min(1),
});

const NewSource = z.object({ id: z.coerce.string(), title: z.coerce.string(), url: z.string().nullish(), publisher: z.string().nullish() });
const ChapterReply = z.object({ summary: z.string().default(""), blocks: z.unknown(), sources: z.array(NewSource).catch([]).default([]) });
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

export function now(): string {
  return new Date().toISOString();
}

export function log(bookId: string, text: string): void {
  store.update(bookId, (b) => {
    b.progress.push({ at: now(), text });
    if (b.progress.length > MAX_PROGRESS_LINES) b.progress.splice(0, b.progress.length - MAX_PROGRESS_LINES);
  });
  const url = pageTitles.readingUrl(text);
  if (url) void addPageTitle(bookId, text, url);
}

/** Puts the page's title on its "Reading <url>" lines once it is known, for the progress feed. */
async function addPageTitle(bookId: string, text: string, url: string): Promise<void> {
  const title = await pageTitles.pageTitle(url);
  if (!title || !store.get(bookId)) return;
  try {
    store.update(bookId, (b) => {
      for (const line of b.progress) if (line.text === text && !line.title) line.title = title;
    });
  } catch {
    // The book went away meanwhile.
  }
}

export interface NewBook {
  mode: schema.BookMode;
  prompt: string;
  material?: string;
  /** Text mode: a web page or PDF to read instead of pasted material. */
  url?: string;
  /** Text mode: an uploaded PDF, base64. */
  pdf?: { name: string; data: string };
  /** Repo mode: a folder on this computer, or a GitHub link (cloned first). */
  repoRoot?: string;
  /** Session mode: the agent's log file (agent is inferred from where it lives when not given). */
  sessionFile?: string;
  sessionAgent?: schema.AgentKind;
  /** Diagram mode: Mermaid text, a trace (HAR, OTLP, Jaeger JSON) or HowBook scene JSON. */
  diagram?: { format: "mermaid" | "trace" | "json"; text: string };
  /** quick (default): the lead diagram first, grown into a book on request; full: the whole book now. */
  depth?: "quick" | "full";
  /** auto: read from the request ("for a beginner"), intermediate when it says nothing. */
  level: schema.Level | "auto";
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
  if (input.mode === "diagram") return importDiagram(input);
  if (input.mode === "topic" && !promptText) throw new Error("Say what you want to understand.");
  if (input.mode === "text" && !input.material?.trim() && !input.url?.trim() && !input.pdf) throw new Error("Paste the text, a link or a PDF to learn from.");
  if (input.mode === "repo" && !input.repoRoot?.trim()) throw new Error("Give the path of a repository folder.");
  if (input.mode === "session" && !input.sessionFile?.trim()) throw new Error("Pick a coding-agent session.");
  let session: schema.SessionRef | undefined;
  let repoRoot = input.repoRoot?.trim().replace(/^~(?=\/|$)/, os.homedir());
  let article: inputs.Article | undefined;
  if (input.mode === "text" && input.pdf) article = await inputs.pdfToText(Buffer.from(input.pdf.data, "base64"), input.pdf.name);
  else if (input.mode === "text" && input.url?.trim() && !input.material?.trim()) article = await inputs.fetchArticle(input.url);
  const github = input.mode === "repo" && repoRoot ? inputs.githubRepo(repoRoot) : undefined;
  if (github) repoRoot = await inputs.cloneGithub(repoRoot!);
  if (input.mode === "repo" && repoRoot && !isDir(repoRoot)) throw new Error(`No folder at ${repoRoot}.`);
  if (input.mode === "session") {
    const file = path.resolve(input.sessionFile!);
    // Only logs inside the agents' own folders: the server must not read arbitrary files for a client.
    const agent = sessions.agentOf(file);
    if (!agent || (input.sessionAgent && input.sessionAgent !== agent)) throw new Error("That file is not a Claude Code, Codex or Copilot session log.");
    const parsed = sessions.parseSession(agent, file);
    if (!parsed.steps) throw new Error("This session has no steps to walk through.");
    session = { agent, id: parsed.id, file, cwd: parsed.cwd, title: parsed.title, startedAt: parsed.startedAt, steps: parsed.steps, filesWritten: parsed.filesWritten };
    // With the project folder still there, the model can read the final code and cite real lines.
    repoRoot = parsed.cwd && isDir(parsed.cwd) ? parsed.cwd : undefined;
  }
  const provider = await providers.pick(input.provider);
  let repo: schema.Book["repo"];
  if (input.mode === "repo" || repoRoot) {
    // Only the name and commit here: the full scan (files, history, sessions) runs with the research.
    repo = { root: repoRoot!, name: github ? `${github.owner}/${github.name}` : path.basename(path.resolve(repoRoot!)), head: await repoContext.headOf(repoRoot!) };
  }
  const material = (article?.text ?? input.material)?.trim().slice(0, MAX_MATERIAL_CHARS);
  const materialSource: schema.Source | undefined = article
    ? { id: "u1", title: article.title, url: article.url, kind: article.url ? "web" : "user", excerpt: material!.slice(0, 400) }
    : material
      ? { id: "u1", title: "Your text", kind: "user", excerpt: material.slice(0, 400) }
      : undefined;
  // A broad request becomes a whole book now; a narrow one starts as one diagram. The wording decides
  // at once; the model's reading of the request refines it before the first step (see `settleIntent`).
  const asking = input.mode === "topic" || input.mode === "text";
  const intent = scope.readIntent(promptText);
  const broad = asking && intent.scope === "broad" && input.depth !== "quick";
  const depth = input.depth ?? (asking && intent.book ? "full" : "quick");
  const levelAuto = input.level === "auto";
  const book = store.save({
    id: blocks.newId("book"),
    schemaVersion: 1,
    tags: [],
    title: session ? titles.draftTitle(session.title) || session.title : input.mode === "repo" ? repo!.name : titles.draftTitle(promptText) || titles.draftTitle(article?.title ?? "") || "Untitled",
    subtitle: "",
    mode: input.mode,
    prompt: promptText,
    level: input.level === "auto" ? (intent.level ?? "intermediate") : input.level,
    levelAuto: levelAuto || undefined,
    asks: asksOf(intent),
    knows: input.knows?.trim() ?? "",
    language: prompts.resolveLanguage(input.language, `${promptText} ${input.knows ?? ""}`),
    length: input.length ?? (intent.short ? "short" : "standard"),
    web: input.mode === "repo" || input.mode === "session" ? false : (input.web ?? true) && provider.webSearch,
    material,
    materialKind: input.mode !== "text" ? undefined : article?.kind === "pdf" ? "pdf" : article ? "link" : "text",
    provider: provider.id,
    depth,
    broad: broad || undefined,
    guide: (depth === "full" && asking && intent.stepByStep) || undefined,
    session,
    repo,
    status: "researching",
    progress: [{ at: now(), text: depth === "full" && asking ? `Started a full ${intent.stepByStep ? "step-by-step guide" : "book"} with ${provider.label}` : `Started with ${provider.label}` }],
    sources: materialSource ? [materialSource] : [],
    glossary: [],
    chapters: [],
    notes: [],
    threads: [],
    kept: [],
    versions: [],
    revising: [],
    costUsd: 0,
    createdAt: now(),
    updatedAt: now(),
  });
  if (asking && promptText) {
    // The model reads the request (title, scope, level, asks); `run` waits for it before the first step.
    intents.set(book.id, { reply: readRequest(book.id, provider, promptText, article?.title), depthFixed: Boolean(input.depth), lengthFixed: Boolean(input.length) });
  } else if (asking && article?.title) void nameBook(book.id, provider, article.title);
  void run(book.id, provider);
  return book;
}

/** A request's model reading still on its way, with what the reader fixed themself. */
interface PendingIntent {
  reply: Promise<IntentReply | undefined>;
  depthFixed: boolean;
  lengthFixed: boolean;
}

const intents = new Map<string, PendingIntent>();

/** The asks of an intent, without empty fields; undefined when it asks nothing. */
export function asksOf(intent: { chapters?: number | null; short?: boolean; code?: boolean; focus?: string }): schema.Book["asks"] {
  const asks: NonNullable<schema.Book["asks"]> = {};
  if (intent.chapters) asks.chapters = intent.chapters;
  if (intent.short) asks.short = true;
  if (intent.code) asks.code = true;
  if (intent.focus?.trim()) asks.focus = intent.focus.trim();
  return Object.keys(asks).length ? asks : undefined;
}

/**
 * Asks the model to read the request: a title (shown at once) and the book it asks for.
 * Failures are quiet: the wording-based reading stays.
 *
 * @returns The parsed reply, or undefined when the call failed or timed out.
 */
async function readRequest(bookId: string, provider: types.Provider, request: string, materialTitle?: string): Promise<IntentReply | undefined> {
  const draft = store.get(bookId)?.title;
  try {
    const res = await provider.complete({
      system: prompts.SYSTEM,
      prompt: prompts.intentPrompt({ request: request.slice(0, QUICK_TITLE_REQUEST_CHARS), language: store.get(bookId)?.language ?? "auto", material: materialTitle }),
      signal: AbortSignal.timeout(INTENT_TIMEOUT_MS),
    });
    const parsed = IntentReply.safeParse(jsonExtract.extractJson(res.text));
    if (!store.get(bookId)) return undefined;
    const title = parsed.success ? titles.cleanTitle(parsed.data.title) : undefined;
    store.update(bookId, (b) => {
      b.costUsd += res.costUsd;
      if (!title || b.titleByReader || b.titleSettled || b.title !== draft) return;
      b.title = title;
      b.titleSettled = true;
    });
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Applies the model's reading of the request to a book that has not started yet. The reader's
 * own choices (depth, length, a level they picked) win over it.
 *
 * @returns What changed, for the progress feed; empty when nothing did.
 */
export function applyIntent(b: schema.Book, reply: IntentReply, fixed: { depth: boolean; length: boolean }): string {
  const before = describeIntent(b);
  if (!fixed.depth && (b.mode === "topic" || b.mode === "text")) {
    if (reply.book !== undefined) b.depth = reply.book || reply.broad ? "full" : "quick";
    if (reply.broad !== undefined) b.broad = (b.depth === "full" && reply.broad) || undefined;
    if (reply.stepByStep !== undefined) b.guide = (b.depth === "full" && reply.stepByStep) || undefined;
  }
  if (b.levelAuto && reply.level) b.level = reply.level;
  const asks = { ...b.asks };
  if (reply.chapters) asks.chapters = reply.chapters;
  if (reply.short) asks.short = true;
  if (reply.code) asks.code = true;
  if (reply.focus?.trim() && !restates(reply.focus, b.prompt)) asks.focus = reply.focus.trim();
  b.asks = asksOf(asks);
  if (!fixed.length && b.asks?.short) b.length = "short";
  const after = describeIntent(b);
  return after === before ? "" : after;
}

/** A focus this close to the request's length is the request itself, not a part of it singled out. */
const FOCUS_RESTATES_SHARE = 0.6;

/** Whether a focus the model read is only the request said again. */
export function restates(focus: string, request: string): boolean {
  const key = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const f = key(focus);
  const r = key(request);
  return f.length > 0 && r.includes(f.slice(0, Math.min(f.length, 12))) && f.length >= FOCUS_RESTATES_SHARE * r.length;
}

/** One line on how the request was read, for the progress feed. */
export function describeIntent(b: schema.Book): string {
  const kind = b.depth === "quick" ? "one diagram first" : b.guide ? "a step-by-step guide" : b.broad ? "a full book" : "a book";
  const parts = [kind, b.levelAuto ? `for ${b.level === "intermediate" ? "a practitioner" : `a${b.level === "expert" ? "n" : ""} ${b.level}`}` : ""];
  if (b.asks?.chapters) parts.push(`${b.asks.chapters} chapter${b.asks.chapters === 1 ? "" : "s"}`);
  if (b.asks?.short) parts.push("short");
  if (b.asks?.code) parts.push("with code");
  if (b.asks?.focus) parts.push(`focus: ${b.asks.focus}`);
  return `Reading your request: ${parts.filter(Boolean).join(", ")}`;
}

/** Waits for the model's reading of a new book's request and applies it. */
async function settleIntent(bookId: string, signal: AbortSignal): Promise<schema.Book> {
  const pending = intents.get(bookId);
  if (!pending) return store.get(bookId)!;
  intents.delete(bookId);
  log(bookId, "Reading your request");
  const reply = await pending.reply;
  if (signal.aborted || !store.get(bookId)) return store.get(bookId)!;
  let line = "";
  const book = store.update(bookId, (b) => {
    if (reply) line = applyIntent(b, reply, { depth: pending.depthFixed, length: pending.lengthFixed });
  });
  log(bookId, line || describeIntent(book));
  return store.get(bookId)!;
}

/**
 * Asks the model for a short title in parallel with the research, so the page shows a real
 * title in seconds instead of the reader's prompt. Failures are quiet: the draft title stays
 * and the research's own title replaces it later.
 *
 * @param bookId The book just created, still showing its draft title.
 * @param provider The provider the book is written with.
 * @param request What the reader asked, or the article's title.
 */
export async function nameBook(bookId: string, provider: types.Provider, request: string): Promise<void> {
  const draft = store.get(bookId)?.title;
  try {
    const res = await provider.complete({
      system: prompts.SYSTEM,
      prompt: prompts.quickTitlePrompt({ request: request.slice(0, QUICK_TITLE_REQUEST_CHARS), language: store.get(bookId)?.language ?? "auto" }),
      signal: AbortSignal.timeout(QUICK_TITLE_TIMEOUT_MS),
    });
    const parsed = jsonExtract.extractJson(res.text) as { title?: unknown } | undefined;
    const title = titles.cleanTitle(parsed?.title);
    if (!store.get(bookId)) return;
    store.update(bookId, (b) => {
      b.costUsd += res.costUsd;
      // Keep a name the reader gave, or one a later stage already set.
      if (!title || b.titleByReader || b.titleSettled || b.title !== draft) return;
      b.title = title;
      b.titleSettled = true;
    });
  } catch {
    // The draft title stays until the research names the book.
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The chapter that holds the opening diagram, if the book has one. */
export function leadOf(book: schema.Book): schema.Chapter | undefined {
  return book.chapters.find((c) => c.kind === "lead");
}

/** The book's chapters after the lead. */
function body(book: schema.Book): schema.Chapter[] {
  return book.chapters.filter((c) => c.kind !== "lead");
}

/** A lead chapter: the short explanation, the diagram, then what to take away from it. */
export function leadChapter(intro: string, scene: schema.Scene, takeaway = ""): schema.Chapter {
  const out: schema.Block[] = [];
  if (intro.trim()) out.push({ id: blocks.newId("md"), type: "markdown", md: intro.trim() });
  out.push({ id: blocks.newId("scene"), type: "scene", scene });
  const after = blocks.stripLinkDefinitions(takeaway);
  if (after.trim()) out.push({ id: blocks.newId("md"), type: "markdown", md: after.trim() });
  return { id: blocks.newId("ch"), kind: "lead", title: scene.title, status: "done", blocks: out, tags: [] };
}

const ORIGIN_CONTEXT: Record<schema.FlowOrigin, string> = {
  ai: "",
  json: "",
  mermaid: "from a Mermaid diagram",
  har: "from a real browser HAR recording",
  otel: "from a real OpenTelemetry trace",
};

/**
 * Makes a quick book from an imported diagram, with no model call: Mermaid, a real trace, or scene JSON.
 *
 * @throws MermaidError, TraceError or SyntaxError when the text cannot be read.
 */
export function importDiagram(input: NewBook): schema.Book {
  const d = input.diagram;
  if (!d?.text.trim()) throw new Error("Paste a Mermaid diagram or a trace.");
  let raw: unknown;
  let origin: schema.FlowOrigin;
  if (d.format === "mermaid") {
    raw = mermaid.parseMermaid(d.text);
    origin = "mermaid";
  } else if (d.format === "trace") {
    const t = trace.traceToScene(JSON.parse(d.text));
    raw = t.scene;
    origin = t.origin;
  } else {
    const j = JSON.parse(d.text) as Record<string, unknown>;
    raw = j.scene ?? j;
    origin = "json";
  }
  const checked = blocks.checkScene(raw, new Set());
  if (!checked.scene) throw new Error(checked.fatal[0] ?? "The diagram could not be used.");
  const scene = checked.scene;
  return store.save({
    id: blocks.newId("book"),
    schemaVersion: 1,
    tags: [],
    title: scene.title,
    subtitle: "",
    mode: "diagram",
    origin,
    prompt: input.prompt.trim(),
    level: input.level === "auto" ? "intermediate" : input.level,
    knows: input.knows?.trim() ?? "",
    language: input.language ?? "auto",
    length: input.length ?? "standard",
    web: input.web ?? true,
    material: d.format === "mermaid" ? d.text.slice(0, MAX_MATERIAL_CHARS) : undefined,
    provider: input.provider ?? "",
    depth: "quick",
    status: "ready",
    progress: [{ at: now(), text: `Imported ${ORIGIN_CONTEXT[origin] ? ORIGIN_CONTEXT[origin].replace(/^from /, "") : "a diagram"}` }],
    sources: [],
    glossary: [],
    chapters: [leadChapter(scene.caption ?? "", scene)],
    notes: [],
    threads: [],
    kept: [],
    versions: [],
    revising: [],
    costUsd: 0,
    createdAt: now(),
    updatedAt: now(),
  });
}

/**
 * Grows a quick book (just its diagram) into a full book: plans chapters that go
 * deeper than the diagram and writes them, keeping the diagram, notes and questions.
 *
 * @throws Error when the book does not exist, is busy, or is already a full book.
 */
export async function grow(bookId: string, opts: { length?: prompts.Length; provider?: string } = {}): Promise<schema.Book> {
  if (running.has(bookId)) throw new Error("This book is busy. Try again when it finishes.");
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  if (book.depth === "full" && body(book).length) throw new Error("This is already a full book.");
  if (!leadOf(book)) throw new Error("Make the diagram first.");
  const provider = await providers.pick(opts.provider || book.provider || undefined);
  const next = store.update(bookId, (b) => {
    b.depth = "full";
    if (opts.length) b.length = opts.length;
    b.provider = provider.id;
    if (b.mode === "diagram") b.web = b.web && provider.webSearch;
    b.status = "researching";
    b.error = undefined;
    b.progress.push({ at: now(), text: `Growing into a full book with ${provider.label}` });
  });
  void run(bookId, provider);
  return next;
}

/** The plan a chapter the reader added is written from. */
export function readerPlan(title: string, goal?: string): string {
  return [`Title: ${title}`, goal?.trim() ? `Goal: ${goal.trim()}` : "", "The reader added this chapter to the outline: cover exactly what its title asks, building on the chapters before it."]
    .filter(Boolean)
    .join("\n");
}

/**
 * Adds a chapter to a book's outline and gets it written: by the running writer when
 * the book is being written, else by a new run.
 *
 * @param input title (required), an optional goal, and the chapter to put it after (default: the end).
 * @throws Error when the book does not exist, is only a diagram so far, or the title is empty.
 */
export async function addChapter(bookId: string, input: { title: string; goal?: string; after?: string }): Promise<schema.Book> {
  const title = input.title.trim();
  if (!title) throw new Error("A chapter needs a title.");
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  if (book.depth === "quick" || !body(book).length) throw new Error("Grow this into a book first.");
  const next = store.update(bookId, (b) => {
    const chapter: schema.Chapter = { id: blocks.newId("ch"), tags: [], title, goal: input.goal?.trim() || undefined, plan: readerPlan(title, input.goal), status: "pending", blocks: [] };
    const at = input.after ? b.chapters.findIndex((c) => c.id === input.after) : -1;
    b.chapters.splice(at >= 0 ? at + 1 : b.chapters.length, 0, chapter);
    b.progress.push({ at: now(), text: `Added chapter: ${title}` });
    if (!running.has(bookId)) {
      b.status = "writing";
      b.error = undefined;
    }
  });
  if (!running.has(bookId)) void run(bookId, await providers.pick(book.provider));
  return next;
}

/**
 * Drops a chapter that is not written yet from the outline. A chapter being written is
 * dropped too; its text is thrown away when it arrives.
 *
 * @throws Error for the opening diagram, a written chapter (revise or undo those instead), or an unknown chapter.
 */
export function dropChapter(bookId: string, chapterId: string): schema.Book {
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  const chapter = book.chapters.find((c) => c.id === chapterId);
  if (!chapter) throw new Error("That chapter no longer exists.");
  if (chapter.kind === "lead") throw new Error("The opening diagram stays.");
  if (chapter.status === "done") throw new Error("Written chapters stay. Revise it instead.");
  return store.update(bookId, (b) => {
    b.chapters = b.chapters.filter((c) => c.id !== chapterId);
    b.progress.push({ at: now(), text: `Dropped chapter: ${chapter.title}` });
  });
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
    b.status = body(b).length ? "writing" : "researching";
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
    let book = await settleIntent(bookId, controller.signal);
    if (book.depth === "quick") {
      if (leadOf(book)?.status !== "done") await sketch(book, provider, controller.signal);
      store.update(bookId, (b) => {
        b.status = "ready";
        b.progress.push({ at: now(), text: "Diagram ready" });
      });
      return;
    }
    // A book from a question or text opens with its overview diagram, so the page is never blank. The
    // research plans from it, so the chapters continue its example instead of contradicting it.
    if (body(book).length === 0 && !leadOf(book) && (book.mode === "topic" || book.mode === "text")) {
      await openWith(book, provider, controller.signal);
      book = store.get(bookId)!;
    }
    if (body(book).length === 0) book = await research(book, provider, controller.signal);
    await writeChapters(bookId, provider, controller.signal);
    const done = store.get(bookId)!;
    const failed = body(done).filter((c) => c.status !== "done").length;
    store.update(bookId, (b) => {
      b.status = failed === body(done).length ? "error" : "ready";
      if (failed) b.error = `${failed} chapter(s) could not be written. Retry to try them again.`;
      b.progress.push({ at: now(), text: failed ? `Finished with ${failed} chapter(s) missing` : "Book ready" });
    });
  } catch (e) {
    // Deleted while it was being written: nothing is left to mark.
    if (!store.get(bookId)) return;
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

/** The agent's name as readers know it. */
export function agentLabel(book: schema.Book): string {
  return book.session ? sessions.AGENT_LABEL[book.session.agent] : "the coding agent";
}

/** Source ids a reply may cite: the book's, plus every step of its session. */
export function citable(book: schema.Book, extra: string[] = []): Set<string> {
  const ids = new Set([...book.sources.map((s) => s.id), ...extra]);
  if (book.session) for (const id of sessionBook.stepIds(sessionBook.load(book)?.steps ?? book.session.steps)) ids.add(id);
  return ids;
}

/** Adds the session steps these blocks cite to the book's sources. */
export function keepCitedSteps(b: schema.Book, written: schema.Block[]): void {
  if (!b.session) return;
  const parsed = sessionBook.load(b);
  if (parsed) sessionBook.addCited(b, written, parsed.stepsList);
}

/** The session transcript for a prompt, or a note when the log is gone. */
export function transcript(book: schema.Book, budget: number, focus: number[] = [], topic = ""): string {
  const parsed = sessionBook.load(book);
  if (!parsed) return "(The session log is no longer on this computer; use the cited steps below.)";
  return sessions.renderTranscript(parsed.stepsList, budget, focus, topic);
}

/**
 * Makes the book's lead: one diagram with a short explanation, from a question,
 * pasted text, a repository or a coding-agent session.
 */
async function sketch(book: schema.Book, provider: types.Provider, signal: AbortSignal): Promise<schema.Book> {
  const onActivity = (t: string) => log(book.id, t);
  let prompt: string;
  if (book.mode === "session") {
    onActivity(`Reading the ${agentLabel(book)} session (${book.session!.steps} steps)`);
    prompt = prompts.sessionSketchPrompt({
      request: book.prompt,
      agent: agentLabel(book),
      title: book.session!.title,
      transcript: transcript(book, sessions.TRANSCRIPT_CHARS),
      filesWritten: book.session!.filesWritten,
      hasCode: Boolean(book.repo),
      level: book.level,
      knows: book.knows,
      language: book.language,
    });
  } else if (book.mode === "repo") {
    onActivity("Scanning the repository, its history and agent sessions");
    const ctx = await repoContext.scan(book.repo!.root);
    prompt = prompts.repoSketchPrompt({ request: book.prompt, repoName: ctx.name, context: repoContext.render(ctx), level: book.level, knows: book.knows, language: book.language, asks: book.asks });
  } else {
    prompt = prompts.flowPrompt({ request: book.prompt || "the material below", material: book.material, level: book.level, knows: book.knows, language: book.language, web: book.web, asks: book.asks, opensBook: book.depth === "full" });
  }
  onActivity(book.mode === "session" ? "Finding the key moves" : book.mode === "repo" ? "Reading the code" : book.web ? "Checking the facts" : "Drawing the diagram");
  const { value, costUsd } = await callJson<{ reply: z.infer<typeof LeadReply>; scene: schema.Scene }>({
    provider,
    prompt,
    tools: { web: book.web, repoRoot: book.repo?.root },
    signal,
    onActivity,
    check: (raw) => {
      const reply = LeadReply.safeParse(raw);
      if (!reply.success) return { fatal: [blocks.shapeProblem('{"title","intro","sources","scene"}', reply.error)] };
      const checked = blocks.checkScene(reply.data.scene, citable(book, reply.data.sources.map((s) => s.id)), book.repo?.root);
      const masked = checked.scene && maskedProblem(`${reply.data.intro ?? ""}\n${sceneText(checked.scene)}`);
      return { value: checked.scene ? { reply: reply.data, scene: checked.scene } : undefined, fatal: masked ? [...checked.fatal, masked] : checked.fatal };
    },
  });
  return store.update(book.id, (b) => {
    // A broad book's research may have added its sources meanwhile: the diagram's citations follow any renumbering.
    const ids = mergeSources(b, value.reply.sources.filter((s) => !/^e\d+$/.test(s.id)), b.mode === "repo" ? "code" : "web");
    // A full book's chapters do the summing up; the takeaway belongs to a diagram read on its own.
    const takeaway = b.depth === "quick" ? (value.reply.takeaway ?? "") : "";
    const lead = leadChapter(renameCites(value.reply.intro, ids), renameCites(value.scene, ids), renameCites(takeaway, ids));
    keepCitedSteps(b, lead.blocks);
    if (!b.titleByReader && !b.titleSettled) b.title = value.reply.title;
    b.chapters = [lead, ...body(b)];
    b.costUsd += costUsd;
  });
}

export function sourcesText(sources: schema.Source[], only?: string[]): string {
  const line = (s: schema.Source, excerpt: boolean) =>
    `[${s.id}] ${s.title}${s.url ? ` <${s.url}>` : ""}${s.publisher ? ` (${s.publisher})` : ""}${excerpt && s.excerpt ? `\n    ${s.excerpt.replace(/\s+/g, " ")}` : ""}`;
  const main = only?.length ? sources.filter((s) => only.includes(s.id)) : [];
  if (!main.length) return sources.map((s) => line(s, true)).join("\n") || "(no sources; mark scene steps inferred)";
  // The chapter's main sources in full; the rest of the book's list by title, so a page the chapter
  // also uses is cited by its own id instead of being given another one.
  const rest = sources.filter((s) => !main.includes(s));
  return [...main.map((s) => line(s, true)), ...(rest.length ? ["Also in this book:", ...rest.map((s) => line(s, false))] : [])].join("\n");
}

/**
 * Where a chapter gave a listed source id to another page: a markdown link sitting next to a
 * citation whose source has a different URL ("[s11] [Challenge Types](https://...)").
 *
 * @returns One line per mislabelled citation, for the repair round; empty when all agree.
 */
export function mislabelledCites(blockList: schema.Block[], sources: schema.Source[]): string[] {
  const urlOf = new Map(sources.filter((x) => x.url).map((x) => [x.id, sameUrl(x.url!)]));
  const out = new Set<string>();
  const link = String.raw`\[[^\]\n]{1,200}\]\((https?:[^)\s]+)\)`;
  const patterns = [new RegExp(String.raw`\[(s\d+)\][^\[\n]{0,40}?${link}`, "g"), new RegExp(String.raw`${link}[^\[\n]{0,10}?\[(s\d+)\]`, "g")];
  for (const b of blockList) {
    const text = b.type === "markdown" ? b.md : b.type === "callout" ? b.md : "";
    for (const [i, re] of patterns.entries()) {
      for (const m of text.matchAll(re)) {
        const [id, url] = i === 0 ? [m[1]!, m[2]!] : [m[2]!, m[1]!];
        const known = urlOf.get(id);
        if (known && known !== sameUrl(url)) out.add(`[${id}] is "${sources.find((x) => x.id === id)!.title}", not ${url}: cite a page that is not in the list under a new id (n1, n2, ...) in "sources".`);
      }
    }
  }
  return [...out];
}

function sourceKind(kind: string | null | undefined, fallback: schema.Source["kind"]): schema.Source["kind"] {
  const parsed = schema.Source.shape.kind.safeParse(kind ?? fallback);
  return parsed.success ? parsed.data : fallback;
}

async function research(book: schema.Book, provider: types.Provider, signal: AbortSignal): Promise<schema.Book> {
  const onActivity = (t: string) => log(book.id, t);
  let prompt: string;
  if (book.mode === "session") {
    onActivity(`Reading the ${agentLabel(book)} session (${book.session!.steps} steps)`);
    prompt = prompts.sessionResearchPrompt({
      request: book.prompt,
      agent: agentLabel(book),
      title: book.session!.title,
      transcript: transcript(book, sessions.TRANSCRIPT_CHARS),
      filesWritten: book.session!.filesWritten,
      hasCode: Boolean(book.repo),
      level: book.level,
      knows: book.knows,
      language: book.language,
      length: book.length,
      asks: book.asks,
    });
  } else if (book.mode === "repo") {
    onActivity("Scanning the repository, its history and agent sessions");
    const ctx = await repoContext.scan(book.repo!.root);
    if (ctx.sessions.length) onActivity(`Found ${ctx.sessions.length} coding-agent session(s) in this repo`);
    prompt = prompts.repoResearchPrompt({
      request: book.prompt,
      repoName: ctx.name,
      context: repoContext.render(ctx),
      level: book.level,
      knows: book.knows,
      language: book.language,
      length: book.length,
      asks: book.asks,
    });
  } else {
    const lead = leadOf(book);
    const scene = lead?.blocks.find((x) => x.type === "scene");
    prompt = prompts.topicResearchPrompt({
      request: book.mode === "diagram" ? `${book.prompt || book.title} (the process in this diagram)` : book.prompt || "the material below",
      userText: book.mode === "diagram" && scene ? blockText(scene) : book.material,
      level: book.level,
      knows: book.knows,
      language: book.language,
      length: book.length,
      web: book.web,
      broad: book.broad,
      guide: book.guide,
      asks: book.asks,
    });
  }
  const lead = leadOf(book);
  if (lead) prompt += prompts.growContext({ lead: lead.blocks.map((x) => blockText(x)).join("\n\n"), sources: sourcesText(book.sources.filter((x) => !/^e\d+$/.test(x.id))) });
  onActivity(book.mode === "session" ? "Planning the walkthrough" : book.mode === "repo" ? "Reading the code" : book.web ? "Researching sources" : "Planning the book");
  const { value: plan, costUsd } = await callJson<Plan>({
    provider,
    prompt,
    tools: { web: book.web, repoRoot: book.repo?.root },
    signal,
    onActivity,
    check: (raw) => {
      const p = Plan.safeParse(raw);
      if (!p.success) return { fatal: [`the plan is invalid: ${p.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`] };
      return { value: p.data, fatal: planProblems(p.data, book) };
    },
  });
  return store.update(book.id, (b) => applyPlan(b, plan, costUsd));
}

/** A bible line that fixes one of the book's code files. */
const BIBLE_FILE = /^\s*file\s+\S+\s*:/im;

/**
 * What a plan breaks of the reader's asks, for a repair round.
 *
 * @returns Problems to fix; empty when the plan honours them.
 */
export function planProblems(plan: Pick<Plan, "chapters" | "bible"> & Partial<Pick<Plan, "sources">>, book: Pick<schema.Book, "asks" | "mode">): string[] {
  const out: string[] = [];
  const asked = book.asks?.chapters;
  if (asked && plan.chapters.length !== asked) out.push(`the reader asked for ${asked} chapter(s); the plan has ${plan.chapters.length}`);
  // A book on a topic invents its running example, so it must fix it; a repo or session has its own.
  const bible = bibleText(plan.bible);
  if ((book.mode === "topic" || book.mode === "text") && !bible) out.push('"bible" is missing: list the book\'s fixed facts as key: value lines');
  // Chapters of a code book are written at once; without the files fixed up front they disagree.
  else if (book.mode === "topic" && book.asks?.code && !BIBLE_FILE.test(bible)) out.push('the book builds code but the "bible" fixes no files: add one line per file, "file <path>: chapter N; <what it exports, with signatures>"');
  const masked = maskedProblem([bible, ...(plan.sources ?? []).map((s) => `${s.title}\n${s.excerpt ?? ""}`)].join("\n"));
  if (masked) out.push(`${masked} (for a source's title, write "Bearer-token" with a hyphen)`);
  return out;
}

/** A source as the model gave it, before it joins the book. */
interface IncomingSource {
  id: string;
  title: string;
  url?: string | null;
  publisher?: string | null;
  excerpt?: string | null;
  kind?: string | null;
}

/** A URL in the form two mentions of the same page share. */
function sameUrl(url: string): string {
  return url.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase();
}

/** The id the reader's own material (pasted text, a page, a PDF) has among a book's sources. */
export const READER_SOURCE = "u1";
/** Titles shorter than this are too generic ("Notes") to match the reader's material by title. */
const MIN_MATCHING_TITLE = 16;

function titleKey(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Whether an incoming source is the reader's own material listed again. */
function isReaderMaterial(s: IncomingSource, own: schema.Source): boolean {
  if (s.id === READER_SOURCE || s.kind === "user") return true;
  if (s.url && own.url && sameUrl(s.url) === sameUrl(own.url)) return true;
  const a = titleKey(s.title);
  const b = titleKey(own.title);
  return a.length >= MIN_MATCHING_TITLE && b.length >= MIN_MATCHING_TITLE && (a.includes(b) || b.includes(a));
}

/**
 * Adds sources to a book without breaking citations. Two calls can number their sources
 * independently (the overview diagram and the research run side by side), so a page the book
 * already has keeps its id, and a new page whose id is taken gets the next free one.
 *
 * @returns How the incoming ids map to the book's ids; apply it with `renameCites`.
 */
/** Orders sources as a reader looks them up: the reader's own material first, then s1, s2, ... by number. */
export function bySourceId(a: schema.Source, b: schema.Source): number {
  const rank = (s: schema.Source) => (s.id === READER_SOURCE ? -1 : Number(/^s(\d+)$/.exec(s.id)?.[1] ?? Number.MAX_SAFE_INTEGER));
  return rank(a) - rank(b) || a.id.localeCompare(b.id);
}

export function mergeSources(b: schema.Book, incoming: IncomingSource[], fallback: schema.Source["kind"]): Map<string, string> {
  const map = new Map<string, string>();
  const byUrl = new Map(b.sources.filter((s) => s.url).map((s) => [sameUrl(s.url!), s.id]));
  const taken = new Set(b.sources.map((s) => s.id));
  // Ids the incoming list still uses are kept free, so a renumbered page never takes one of them.
  const reserved = new Set(incoming.map((x) => x.id));
  const nextId = () => {
    let n = 1;
    while (taken.has(`s${n}`) || reserved.has(`s${n}`)) n++;
    return `s${n}`;
  };
  const own = b.sources.find((x) => x.id === READER_SOURCE);
  for (const s of incoming) {
    if (map.has(s.id)) continue;
    // The reader's own material is already u1: a re-listing of it (as u1, as "user", or by its title) is not a new source.
    if (own && isReaderMaterial(s, own)) {
      map.set(s.id, own.id);
      continue;
    }
    const known = s.url ? byUrl.get(sameUrl(s.url)) : undefined;
    if (known) {
      map.set(s.id, known);
      continue;
    }
    // Pages a chapter adds come as n1, n2, ...: they join the book's s-numbering.
    const id = taken.has(s.id) || !/^s\d+$/.test(s.id) ? nextId() : s.id;
    taken.add(id);
    map.set(s.id, id);
    if (s.url) byUrl.set(sameUrl(s.url), id);
    b.sources.push({ id, title: s.title, url: s.url ?? undefined, publisher: s.publisher ?? undefined, excerpt: s.excerpt ?? undefined, kind: sourceKind(s.kind, fallback) });
  }
  b.sources.sort(bySourceId);
  return map;
}

/** A cite id worth rewriting in prose: a letter and at least two characters, so code like `a[1]` or `x[i]` is left alone. */
const CITE_ID = /^(?=.*[a-z])[\w.-]{2,}$/i;

/** Rewrites citations ([s3] in text, sourceId in step refs) by an id map; ids not in it stay. */
export function renameCites<T>(value: T, map: Map<string, string>): T {
  if (![...map].some(([from, to]) => from !== to)) return value;
  const json = JSON.stringify(value)
    .replace(/\[([\w.-]+)\](?!\()/g, (m, id: string) => (map.has(id) && CITE_ID.test(id) ? `[${map.get(id)}]` : m))
    .replace(/"sourceId":"([\w.-]+)"/g, (m, id: string) => (map.has(id) ? `"sourceId":"${map.get(id)}"` : m));
  return JSON.parse(json) as T;
}

/** Copies a research plan onto a book: title, unique sources, glossary and pending chapters. */
export function applyPlan(b: schema.Book, plan: Plan, costUsd: number): schema.Book {
  const fallbackKind: schema.Source["kind"] = b.mode === "repo" ? "code" : b.mode === "session" ? "session" : "web";
  // Session steps become sources from the log itself when cited, not from the model's summary.
  const ids = mergeSources(b, plan.sources.filter((s) => !(b.session && /^e\d+$/.test(s.id))), fallbackKind);
  plan = { ...plan, chapters: renameCites(plan.chapters, ids).map((c) => ({ ...c, sourceIds: [...new Set(c.sourceIds.map((id) => ids.get(id) ?? id))] })) };
  b.bible = renameCites(bibleText(plan.bible), ids) || undefined;
  // A title the reader gave the book stays when it grows.
  if (!b.titleByReader) {
    if (!b.titleSettled) b.title = plan.title;
    b.subtitle = plan.subtitle;
  }
  b.glossary = plan.glossary;
  // The lead diagram stays first; planned chapters follow it.
  b.chapters = [...b.chapters.filter((c) => c.kind === "lead"), ...plan.chapters.map((c) => ({
    id: blocks.newId("ch"),
    tags: [],
    title: c.title,
    goal: c.goal,
    plan: [
      `Title: ${c.title}`,
      `Goal: ${c.goal}`,
      c.points.length ? `Key points:\n${c.points.map((p) => `- ${p}`).join("\n")}` : "",
      c.examples.length ? `${OWNS_HEADER}\n${c.examples.map((p) => `- ${p}`).join("\n")}` : "",
      c.scenes.length ? `Scenes to draw:\n${c.scenes.map((p) => `- ${p}`).join("\n")}` : "",
      c.files.length ? `Files to read: ${c.files.join(", ")}` : "",
      c.sourceIds.length ? `Main sources: ${c.sourceIds.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    status: "pending" as const,
    blocks: [],
  }))];
  b.status = "writing";
  b.costUsd += costUsd;
  const planned = b.chapters.filter((c) => c.kind !== "lead").length;
  b.progress.push({ at: now(), text: b.session ? `Planned ${planned} chapters` : `Planned ${planned} chapters from ${b.sources.length} sources` });
  return b;
}

/**
 * Draws a broad book's overview diagram next to the research. It is a bonus: when it
 * fails, the book goes on without it and the reason goes to the progress feed.
 */
async function openWith(book: schema.Book, provider: types.Provider, signal: AbortSignal): Promise<void> {
  try {
    await sketch(book, provider, signal);
    store.update(book.id, (b) => {
      b.progress.push({ at: now(), text: "Overview diagram ready" });
    });
  } catch (e) {
    if (!signal.aborted) log(book.id, `Skipped the overview diagram: ${(e as Error).message}`);
  }
}

/** The header of a chapter plan's list of the examples it owns. */
export const OWNS_HEADER = "Examples this chapter owns:";

/** The "- item" lines under a header in a chapter plan. */
export function planList(plan: string | undefined, header: string): string[] {
  if (!plan) return [];
  const lines = plan.split("\n");
  const at = lines.findIndex((l) => l.trim() === header);
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!/^\s*- /.test(l)) break;
    out.push(l.replace(/^\s*- /, "").trim());
  }
  return out;
}

/**
 * The outline as the chapter writer sees it: every planned chapter in order, with its goal, its
 * key points and the examples it owns, and what the written ones already explain. The writer
 * sees what belongs elsewhere, so it does not tell it again.
 */
export function outlineText(book: schema.Book): string {
  return body(book)
    .map((c, i) => {
      const lines = [`${i + 1}. ${c.title}${c.goal ? `: ${c.goal}` : ""}`];
      const points = planList(c.plan, "Key points:");
      const owns = planList(c.plan, OWNS_HEADER);
      if (points.length) lines.push(`   Points: ${points.join("; ")}`);
      if (owns.length) lines.push(`   Owns: ${owns.join("; ")}`);
      if (c.status === "done" && c.summary) lines.push(`   Written: ${c.summary}`);
      return lines.join("\n");
    })
    .join("\n");
}

/**
 * Writes the book's unwritten chapters in outline order, a few at a time. The queue is read
 * from the store each time, so chapters the reader adds, drops or renames meanwhile are honoured.
 *
 * A book that builds files (a guide, or a book that asked for code) writes its first chapter
 * alone, so the others start from the project it sets up; the middle chapters at once, keeping
 * to the files the plan fixed; and its last chapter after them, so it can list the files exactly
 * as built. A consistency pass then fixes where the chapters written at once disagree.
 */
async function writeChapters(bookId: string, provider: types.Provider, signal: AbortSignal): Promise<void> {
  const claimed = new Set<string>();
  let wrote = 0;
  const next = (holdLast: boolean): schema.Chapter | undefined => {
    const b = store.get(bookId);
    const chapters = b ? body(b) : [];
    const c = chapters.find((x, i) => x.status !== "done" && !claimed.has(x.id) && !(holdLast && i === chapters.length - 1 && i > 0));
    if (c) claimed.add(c.id);
    return c;
  };
  const write = async (c: schema.Chapter): Promise<void> => {
    await writeChapter(store.get(bookId)!, c, provider, signal);
    wrote++;
    // A chapter that ran out of time tries again tighter at once, so the chapters after it, the last one above all, see it written.
    const after = body(store.get(bookId)!).find((x) => x.id === c.id);
    if (after?.status === "error" && TIMED_OUT.test(after.error ?? "") && !signal.aborted) await writeChapter(store.get(bookId)!, after, provider, signal);
  };
  const worker = (holdLast: boolean) => async (): Promise<void> => {
    for (let c = next(holdLast); c && !signal.aborted; c = next(holdLast)) await write(c);
  };
  const lanes = (holdLast: boolean) => Promise.all(Array.from({ length: CHAPTER_CONCURRENCY }, worker(holdLast)));
  const anchored = buildsFiles(store.get(bookId));
  const first = anchored ? next(false) : undefined;
  if (first && !signal.aborted) await write(first);
  await lanes(anchored);
  await lanes(false);
  for (let pass = 0; pass < CHAPTER_RETRY_PASSES && !signal.aborted; pass++) {
    const failed = body(store.get(bookId)!).filter((c) => c.status === "error" && !LASTING_FAILURE.test(c.error ?? ""));
    if (!failed.length) break;
    log(bookId, `Trying ${failed.length} failed chapter${failed.length === 1 ? "" : "s"} again`);
    for (const c of failed) claimed.delete(c.id);
    await lanes(false);
  }
  if (anchored && wrote > 0 && !signal.aborted) await reconcile(bookId, provider, signal);
}

async function writeChapter(book: schema.Book, chapter: schema.Chapter, provider: types.Provider, signal: AbortSignal): Promise<void> {
  const index = body(book).findIndex((c) => c.id === chapter.id);
  const outline = outlineText(book);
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
  const ctx: blocks.BlockContext = { sourceIds: citable(book), repoRoot: book.repo?.root };
  const mainSources = /Main sources: (.*)/.exec(chapter.plan ?? "")?.[1]?.split(/,\s*/);
  const files = buildsFiles(book) ? builtFiles(body(store.get(book.id) ?? book).slice(0, index)) : new Map<string, BuiltFile>();
  // The chapter's error is still the last try's here: a try that ran out of time is retried tighter.
  const shorter = TIMED_OUT.test(chapter.error ?? "");
  try {
    const material = book.session
      ? `\n\nSESSION TRANSCRIPT:\n${transcript(book, CHAPTER_TRANSCRIPT_CHARS, [...(chapter.plan ?? "").matchAll(/\be(\d{1,6})\b/g)].map((m) => Number(m[1])), `${chapter.title}\n${chapter.plan ?? ""}`)}`
      : book.material ? `\n\nTHE READER'S TEXT [u1]:\n${book.material}` : "";
    const { value, costUsd } = await callJson<{ summary: string; blocks: schema.Block[]; sources: z.infer<typeof NewSource>[] }>({
      provider,
      prompt: prompts.chapterPrompt({
        bookTitle: book.title,
        plan: outline,
        chapterIndex: index,
        chapterCount: body(book).length,
        chapter: chapter.plan ?? chapter.title,
        sources: (book.session ? sourcesText(book.sources.filter((x) => !/^e\d+$/.test(x.id))) : sourcesText(book.sources, mainSources)) + material,
        level: book.level,
        knows: book.knows,
        language: book.language,
        repo: Boolean(book.repo),
        session: book.session ? agentLabel(book) : undefined,
        broad: book.broad,
        guide: book.guide,
        bible: book.bible,
        asks: book.asks,
        lead: leadText(store.get(book.id) ?? book),
        material: Boolean(book.material),
        files: builtFilesText(files),
        shorter,
      }),
      tools: { repoRoot: book.repo?.root },
      signal,
      onActivity: (t) => log(book.id, `Ch ${index + 1} · ${t}`),
      check: (raw) => {
        const reply = ChapterReply.safeParse(raw);
        if (!reply.success) return { fatal: [blocks.shapeProblem('{"summary": "...", "blocks": [...], "sources": [...]}', reply.error)] };
        const added = reply.data.sources.filter((x) => /^n\d+$/.test(x.id));
        const n = blocks.normalizeBlocks(reply.data.blocks, { ...ctx, sourceIds: new Set([...ctx.sourceIds, ...added.map((x) => x.id)]) });
        const fatal = [...n.fatal, ...chapterProblems(n.blocks, book), ...fileDrift(n.blocks, files), ...mislabelledCites(n.blocks, store.get(book.id)?.sources ?? book.sources)];
        return { value: n.blocks.length ? { summary: reply.data.summary, blocks: n.blocks, sources: added } : undefined, fatal };
      },
    });
    store.update(book.id, (b) => {
      const c = b.chapters.find((x) => x.id === chapter.id);
      if (c) {
        c.status = "done";
        c.summary = value.summary;
        c.blocks = dropTitleHeading(renameCites(value.blocks, mergeSources(b, value.sources, "web")), c.title);
      }
      keepCitedSteps(b, value.blocks);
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

/** Characters of the book the consistency pass reads: the longest graded book (9 Go chapters, 33k words) is about 227k, so this fits it with room to spare. */
export const CONSISTENCY_BOOK_CHARS = 320_000;

const ConsistencyReply = z.object({
  edits: z
    .array(z.object({ chapter: z.coerce.number().int(), find: z.string().min(1), replace: z.string(), why: z.string().default("") }))
    .catch([])
    .default([]),
});
export type Edit = z.infer<typeof ConsistencyReply>["edits"][number];

/**
 * The book's written chapters as one text for the consistency pass, each under a numbered
 * heading. Code from the repository is named but not shown: it is the file itself, not editable.
 */
export function editorText(book: schema.Book, budget = CONSISTENCY_BOOK_CHARS): string {
  const chapters = body(book).map((c, i) => {
    const parts = c.status !== "done" ? ["(not written)"] : c.blocks.map((b) =>
      b.type === "code"
        ? b.ref ? `(code from ${b.ref.file}:${b.ref.startLine}-${b.ref.endLine})` : `\`\`\`${b.lang}${b.caption ? ` caption: ${b.caption}` : ""}\n${b.code.trimEnd()}\n\`\`\``
        : b.type === "callout" ? `> ${b.tone}${b.title ? `: ${b.title}` : ""}\n${b.md}`
        : blockText(b));
    return `=== CHAPTER ${i + 1}: ${c.title} ===\n${parts.join("\n\n")}`;
  });
  const text = chapters.join("\n\n");
  return text.length > budget ? `${text.slice(0, budget)}\n(the rest of the book is cut off here)` : text;
}

type EditableText = { get: () => string; set: (t: string) => void };

/** The texts an edit may change in a block: every piece of wording the consistency pass is shown, except a repository file's code. */
function editableTexts(b: schema.Block): EditableText[] {
  switch (b.type) {
    case "markdown":
      return [{ get: () => b.md, set: (t) => (b.md = t) }];
    case "callout":
      return [{ get: () => b.md, set: (t) => (b.md = t) }, { get: () => b.title ?? "", set: (t) => (b.title = t) }];
    case "code":
      return b.ref ? [] : [{ get: () => b.code, set: (t) => (b.code = t) }, { get: () => b.caption ?? "", set: (t) => (b.caption = t) }];
    case "quiz":
      return [
        { get: () => b.question, set: (t) => (b.question = t) },
        ...b.options.map((_, i): EditableText => ({ get: () => b.options[i]!, set: (t) => (b.options[i] = t) })),
        { get: () => b.explanation, set: (t) => (b.explanation = t) },
      ];
    case "scene":
      return [
        { get: () => b.scene.title, set: (t: string) => (b.scene.title = t) },
        ...[...b.scene.steps, ...(b.scene.branches ?? []).flatMap((br) => br.steps)].flatMap((st): EditableText[] => [
          { get: () => st.label, set: (t) => (st.label = t) },
          { get: () => st.narration, set: (t) => (st.narration = t) },
          { get: () => st.payload ?? "", set: (t) => (st.payload = t) },
        ]),
      ];
  }
}

/** The places `find` occurs among the chapters' editable texts, counting each occurrence. */
function occurrences(chapters: schema.Chapter[], find: string): { hits: EditableText[]; count: number } {
  const hits = chapters.flatMap((c) => c.blocks.flatMap(editableTexts)).filter((t) => t.get().includes(find));
  return { hits, count: hits.reduce((n, t) => n + t.get().split(find).length - 1, 0) };
}

/**
 * Applies the consistency pass's edits to the book's chapters in place. An edit applies only when
 * its text occurs exactly once in its chapter (or, when the pass named the wrong chapter and the
 * text is not there, exactly once in the whole book), so a misquoted or ambiguous one changes nothing.
 *
 * @param chapters The book's chapters after its lead, numbered from 1 as the pass saw them.
 * @returns How many applied, and why each other one did not.
 */
export function applyEdits(chapters: schema.Chapter[], edits: Edit[]): { applied: number; skipped: string[] } {
  let applied = 0;
  const skipped: string[] = [];
  for (const e of edits.slice(0, prompts.MAX_CONSISTENCY_EDITS)) {
    const c = chapters[e.chapter - 1];
    const find = e.find.trim();
    if (!c || c.status !== "done") { skipped.push(`chapter ${e.chapter} is not a written chapter`); continue; }
    if (!find || find === e.replace.trim()) { skipped.push(`chapter ${e.chapter}: the edit changes nothing`); continue; }
    if (maskedProblem(e.replace)) { skipped.push(`chapter ${e.chapter}: the new text was masked`); continue; }
    let { hits, count } = occurrences([c], find);
    if (count === 0) ({ hits, count } = occurrences(chapters.filter((x) => x.status === "done"), find));
    if (count !== 1) { skipped.push(`chapter ${e.chapter}: the text to change occurs ${count} times`); continue; }
    const t = hits[0]!;
    t.set(t.get().replace(find, () => e.replace.trim()));
    applied++;
  }
  return { applied, skipped };
}

/**
 * The consistency pass: one call reads the finished book and fixes where chapters written at
 * once disagree (names, signatures, files, tests) or explain the same thing again. It never
 * fails the book; without it the chapters stand as written.
 */
async function reconcile(bookId: string, provider: types.Provider, signal: AbortSignal): Promise<void> {
  const book = store.get(bookId);
  if (!book || body(book).filter((c) => c.status === "done").length < 2) return;
  log(bookId, "Checking the chapters against each other");
  try {
    const { value, costUsd } = await callJson<Edit[]>({
      provider,
      prompt: prompts.consistencyPrompt({ bookTitle: book.title, bible: book.bible, book: editorText(book) }),
      signal,
      check: (raw) => {
        const reply = ConsistencyReply.safeParse(raw);
        return reply.success ? { value: reply.data.edits, fatal: [] } : { fatal: [blocks.shapeProblem('{"edits": [...]}', reply.error)] };
      },
    });
    let result = { applied: 0, skipped: [] as string[] };
    store.update(bookId, (b) => {
      result = applyEdits(body(b), value);
      b.costUsd += costUsd;
    });
    log(bookId, `Consistency check: ${result.applied} fix${result.applied === 1 ? "" : "es"}${result.skipped.length ? `, ${result.skipped.length} skipped (${result.skipped[0]})` : ""}`);
  } catch (e) {
    log(bookId, `Consistency check skipped: ${(e as Error).message}`);
  }
}

/**
 * Whether the book's chapters build one set of files the reader keeps: a step-by-step guide, or
 * a book that asked for code. Each chapter sees the files the chapters written so far built.
 */
export function buildsFiles(book: Pick<schema.Book, "guide" | "asks"> | undefined): boolean {
  return Boolean(book?.guide || book?.asks?.code);
}

/** A file a guide's steps built: its latest text and the step that wrote it. */
export type BuiltFile = { lang: string; code: string; chapter: number };

/**
 * The file a code block holds, when its caption starts with the file's path ("app/server.js: ...",
 * "保存为 /opt/app/compose.yaml"). Commands and output name no file this way.
 */
const FILE_CAPTION = /^\s*(?:保存为|保存到|写入|最终文件[:：]?|save (?:it )?as|final file[:：]?|file[:：]?)?\s*`?((?:~|\.{1,2})?\/?(?:[\w.@-]+\/)*(?:[\w@-]*\.[\w.-]*\w|Dockerfile|Makefile|Caddyfile|Procfile|[\w.@-]+(?=\/?`?\s*[:：(（，,]))|(?:~|\.{1,2})?\/(?:[\w.@-]+\/)+[\w.@-]+)`?(?=$|[\s:：(（，,。;；])/i;

/** A directory listing drawn as a tree: it names folders, it is not a file the reader saves. */
const DIRECTORY_TREE = /[├└]──/;

/** The path a code block's caption names as its file, or undefined. */
export function filePath(block: schema.Block): string | undefined {
  if (block.type !== "code" || !block.caption || DIRECTORY_TREE.test(block.code)) return undefined;
  const p = FILE_CAPTION.exec(block.caption)?.[1];
  return p && (p.includes("/") || p.includes(".") || /^(Dockerfile|Makefile|Caddyfile|Procfile)$/i.test(p)) ? p : undefined;
}

/** A shell command that writes a file from a here-document: `tee path <<'EOF'` ... `EOF`, maybe a chmod after. */
const HEREDOC = /^[^\n]*<<-?\s*['"]?(\w+)['"]?[^\n]*\n([\s\S]*?)\n\1[ \t]*(?:\n|$)/;

/** A file block's contents: the here-document's body when the block is the command that writes it. */
export function fileText(code: string): string {
  return HEREDOC.exec(code.trim())?.[2] ?? code;
}

/** Every file the given chapters built, at its latest version, by path. */
export function builtFiles(chapters: schema.Chapter[]): Map<string, BuiltFile> {
  const files = new Map<string, BuiltFile>();
  chapters.forEach((c, i) => {
    if (c.status !== "done") return;
    for (const b of c.blocks) {
      const p = filePath(b);
      if (p && b.type === "code") {
        files.delete(p);
        files.set(p, { lang: b.lang, code: fileText(b.code), chapter: i });
      }
    }
  });
  return files;
}

/**
 * How much of the built files a step sees: a small app's whole set of configs and sources fits
 * (the deploy guides tested had about 9k characters), and it still leaves room for the sources.
 */
export const BUILT_FILES_CHARS = 20000;

/** The built files as text for the next step, the most recently changed first when they do not all fit. */
export function builtFilesText(files: Map<string, BuiltFile>): string {
  const parts: string[] = [];
  let used = 0;
  for (const [p, f] of [...files].reverse()) {
    const part = `${p} (as of step ${f.chapter + 1}):\n\`\`\`${f.lang}\n${f.code.trimEnd()}\n\`\`\``;
    if (used + part.length > BUILT_FILES_CHARS) break;
    parts.unshift(part);
    used += part.length;
  }
  return parts.join("\n\n");
}

/** A caption that says the file is the earlier one again: final, unchanged, the same. */
const SAME_FILE_CLAIM = /最终|不变|未变|一致|相同|原样|final|unchanged|same as|as built|as before/i;
/** A caption that says what the step changes in the file: a new version, which may differ. */
const CHANGE_CLAIM = /新版本|新增|增加|添加|修改|追加|替换|更新|改为|new version|\badds?\b|\badded\b|\bchanges?\b|\bchanged\b|\bupdated?\b|\breplaces?\b/i;

/** A section heading that lists the files as they end up: what follows repeats them. */
const FINAL_FILES_HEADING = /最终|完整文件|全部文件|final|all (?:the )?files/i;

/**
 * Files a step says it repeats unchanged (or as final) but that differ from the version built
 * before: the drift that breaks a reader who copies both. Versions shown earlier in the same
 * chapter count, so "here is the new compose.yaml" followed by its final listing is fine.
 */
export function fileDrift(written: schema.Block[], earlier: Map<string, BuiltFile>): string[] {
  const latest = new Map([...earlier].map(([p, f]) => [p, f.code]));
  const norm = (t: string) => t.replace(/[ \t]+$/gm, "").trim();
  const out: string[] = [];
  let heading = "";
  for (const b of written) {
    if (b.type === "markdown") heading = [...b.md.matchAll(/^#{2,4}\s+(.+)$/gm)].pop()?.[1] ?? heading;
    const p = filePath(b);
    if (!p || b.type !== "code") continue;
    const before = latest.get(p);
    const caption = b.caption ?? "";
    const claimsSame = !CHANGE_CLAIM.test(caption) && (SAME_FILE_CLAIM.test(caption) || FINAL_FILES_HEADING.test(heading));
    if (before !== undefined && norm(before) !== norm(fileText(b.code)) && claimsSame)
      out.push(`${p} is labelled final or unchanged but differs from the version the reader already has: copy that version exactly, or show the change as this step's new version and say what changed`);
    latest.set(p, fileText(b.code));
  }
  return out;
}

/**
 * Sentences about the book's own sourcing rather than its subject ("illustrative", "not measured",
 * "按代码推断"). The words alone can be the subject (type inference), so only phrasings that
 * describe the writer's method count.
 */
const META_TALK = /\b(?:illustrative|for illustration|not (?:a )?measured|reconstructed from|(?:is|are|was|were) inferred|cannot (?:be )?claim(?:ed)?|does not claim)\b|(?:依据|根据|按).{0,12}推断|(?:标记为|属于|是)推断|示意值|演示值|并非实测|不能(?:宣称|声称)|不代表实测/gi;
/** A chapter may say a couple of these where they matter; more is the hedging the reader tires of. */
const META_TALK_ALLOWED = 2;

/** Sentences about the writer's own tools ("the tools here cannot execute Go", "these commands were not run"): never part of the book. */
const TOOL_TALK = /\b(?:(?:available |my |the )tools?(?: here)?(?: [\w ,]{0,30})? (?:can only|cannot|can't|could not|couldn't|do not|don't)|(?:these|the above|those) (?:commands|tests|steps) (?:were|have) not (?:been )?(?:run|executed)|I (?:could|can)(?:not|n't) (?:run|execute))\b|(?:这些|以上|上述)(?:命令|测试)(?:都)?(?:并)?未(?:实际)?(?:运行|执行)|(?:工具|环境)(?:只能|无法)(?:读取|运行|执行)/gi;

/** Languages whose statements go one per line; a shell one-liner joined with ";" is normal and not checked. */
const LAID_OUT_LANGS = new Set(["go", "ts", "typescript", "js", "javascript", "tsx", "jsx", "java", "rust", "rs", "c", "cpp", "csharp", "cs", "kotlin", "swift", "python", "py"]);
/** Statement separators on one line past which code is packed: a Go or C `for` header has two. */
const PACKED_SEPARATORS = 3;

/** Whether a code block packs several statements onto lines to look shorter. */
export function packedCode(b: schema.Block): boolean {
  if (b.type !== "code" || b.ref || !LAID_OUT_LANGS.has(b.lang.toLowerCase())) return false;
  return b.code.split("\n").some((line) => (line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""').match(/;\s*\S/g)?.length ?? 0) >= PACKED_SEPARATORS);
}

/** Six or more asterisks in a row: what a provider leaves where it masked a secret-looking phrase mid-sentence. */
const MASKED_TEXT = /.{0,30}\*{6,}.{0,30}/;

/**
 * The repair a text needs when a provider masked a credential-like phrase in it.
 *
 * @returns The problem to fix, or undefined when nothing was masked.
 */
export function maskedProblem(text: string): string | undefined {
  const masked = text.match(MASKED_TEXT);
  return masked
    ? `text was cut where it reads "${masked[0].trim()}" (a credential-like phrase was masked): rephrase it without a token, password or auth header value: never write Bearer followed by a value; in curl use --oauth2-bearer "$API_TOKEN", in code "Bearer " + token, in a diagram "token from $API_TOKEN"`
    : undefined;
}

/** Everything a scene shows in words: its steps' labels, payloads and narration, branches too. */
function sceneText(s: schema.Scene | undefined): string {
  const steps = [...(s?.steps ?? []), ...(s?.branches ?? []).flatMap((b) => b.steps)];
  return steps.map((st) => [st.label, st.payload, st.narration].filter(Boolean).join("\n")).join("\n");
}

/** How much of the opening diagram each chapter sees: its steps in short, enough to continue its story. */
export const LEAD_TEXT_CHARS = 6000;
/** Each step of the opening diagram, clipped to its gist. */
const LEAD_STEP_CHARS = 220;

/**
 * The book's opening diagram as text, for the chapters that continue its story.
 *
 * @returns Its explanation and numbered steps (branches after them), clipped to LEAD_TEXT_CHARS; empty when there is none.
 */
export function leadText(book: schema.Book): string {
  const lead = leadOf(book);
  if (!lead || lead.status !== "done") return "";
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const lines: string[] = [];
  for (const b of lead.blocks) {
    if (b.type === "markdown") lines.push(clip(b.md.replace(/\s+/g, " "), LEAD_STEP_CHARS * 2));
    if (b.type !== "scene") continue;
    lines.push(`Diagram "${b.scene.title}"`);
    b.scene.steps.forEach((st, i) => lines.push(`${i + 1}. ${st.label}${st.payload ? ` [${st.payload}]` : ""}: ${clip(st.narration, LEAD_STEP_CHARS)}`));
    for (const br of b.scene.branches ?? []) lines.push(`Branch "${br.label}": ${clip(br.description ?? "", LEAD_STEP_CHARS)}`);
  }
  return clip(lines.join("\n"), LEAD_TEXT_CHARS);
}

/** The first heading of a chapter when it only repeats the chapter's title. */
export function dropTitleHeading(blockList: schema.Block[], title: string): schema.Block[] {
  const key = (t: string) => t.toLowerCase().replace(/^(step|第)\s*\d+\s*[:：.、步]?\s*/i, "").replace(/[^\p{L}\p{N}]+/gu, "");
  const first = blockList[0];
  if (first?.type !== "markdown") return blockList;
  const m = /^#{2,4}\s+(.+)(?:\n+|$)/.exec(first.md);
  if (!m || key(m[1]!) !== key(title)) return blockList;
  const rest = first.md.slice(m[0].length);
  return rest.trim() ? [{ ...first, md: rest }, ...blockList.slice(1)] : blockList.slice(1);
}

/** A broad chapter has the sections of a book chapter; fewer than this is an overview. */
export const MIN_BROAD_SECTIONS = 3;

/**
 * What a written chapter lacks that its book needs, for a repair round.
 *
 * @returns Problems to fix; empty when the chapter is complete.
 */
export function chapterProblems(written: schema.Block[], book: Pick<schema.Book, "broad" | "asks">): string[] {
  const out: string[] = [];
  if (!written.some((b) => b.type === "scene")) out.push("the chapter needs at least one valid scene block");
  if (book.asks?.code && !written.some((b) => b.type === "code")) out.push("the reader asked for code: add at least one code block with real, runnable code");
  const prose = written.map((b) => (b.type === "markdown" ? b.md : b.type === "callout" ? b.md : b.type === "scene" ? (b.scene?.steps ?? []).map((st) => st.narration).join("\n") : ""));
  const meta = prose.join("\n").match(META_TALK) ?? [];
  const masked = maskedProblem(written.map((b) => (b.type === "code" ? b.code : b.type === "scene" ? sceneText(b.scene) : b.type === "markdown" || b.type === "callout" ? b.md : "")).join("\n"));
  if (meta.length > META_TALK_ALLOWED) out.push(`remove the sentences about your own sourcing or method (${[...new Set(meta.map((m) => m.toLowerCase()))].slice(0, 4).map((m) => `"${m}"`).join(", ")}): state the facts; put "probably" inside a sentence whose claim is uncertain`);
  const tools = prose.join("\n").match(TOOL_TALK);
  if (tools) out.push(`remove what you say about your own tools ("${tools[0]}"): give each command with the output the reader should see, as a check they run`);
  if (written.some(packedCode)) out.push("a code block packs several statements onto one line: lay the code out normally, one statement per line, and show less of it if the chapter runs long");
  if (masked) out.push(masked);
  if (book.broad) {
    const sections = written.filter((b) => b.type === "markdown").reduce((n, b) => n + (b.md.match(/^###\s/gm)?.length ?? 0), 0);
    if (sections < MIN_BROAD_SECTIONS) out.push(`a chapter of this book needs ${MIN_BROAD_SECTIONS} or more ### sections; it has ${sections}`);
  }
  return out;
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
  const earlier = threadChain(book, input.parentId ?? null)
    .map((t) => `Q: ${t.question}\nA: ${t.answer.map((b) => blockText(b)).join("\n").slice(0, THREAD_ANSWER_CHARS)}`)
    .join("\n\n");
  const ctx: blocks.BlockContext = { sourceIds: citable(book), repoRoot: book.repo?.root };
  const setThread = (change: (t: schema.Thread) => void, cost = 0) =>
    store.update(book.id, (b) => {
      const t = b.threads.find((x) => x.id === threadId);
      if (t) {
        change(t);
        keepCitedSteps(b, t.answer);
      }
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
        history: earlier,
        question: input.question,
        action: input.action,
        sources: sourcesText(book.sources) + (book.session ? `\n\nSESSION TRANSCRIPT:\n${transcript(book, ASK_TRANSCRIPT_CHARS)}` : ""),
        level: book.level,
        knows: book.knows,
        language: prompts.detectLanguage(input.question) ?? book.language,
        repo: Boolean(book.repo),
        session: book.session ? agentLabel(book) : undefined,
        reader: history.readerContext(book, chapter.id),
      }),
      tools: { web: book.web && input.action === "deeper", repoRoot: book.repo?.root },
      check: (raw) => {
        const reply = AskReply.safeParse(raw);
        if (!reply.success) return { fatal: [blocks.shapeProblem('{"blocks": [...], "followUps": [...]}', reply.error)] };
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
    const version = history.snapshot(b, chapter.id, `Added your question: ${t.question.length > 60 ? `${t.question.slice(0, 57)}…` : t.question}`)!;
    const at = chapter.blocks.findIndex((x) => x.id === t.anchor.blockId);
    const inserted: schema.Block[] = [
      { id: blocks.newId("callout"), type: "callout", tone: "tip", title: t.question, md: "_Added from your question._" },
      ...t.answer.map((x) => ({ ...x, id: blocks.newId(x.type) })),
    ];
    const where = at >= 0 ? at + 1 : chapter.blocks.length;
    chapter.blocks.splice(where, 0, ...inserted);
    history.recordChange(version, chapter, [], inserted.map((x) => x.id), where > 0 ? chapter.blocks[where - 1]!.id : null);
    t.mergedAt = now();
  });
}

function leadScene(book: schema.Book): { lead: schema.Chapter; block: Extract<schema.Block, { type: "scene" }> } {
  const lead = leadOf(book);
  const block = lead?.blocks.find((x): x is Extract<schema.Block, { type: "scene" }> => x.type === "scene");
  if (!lead || !block) throw new Error("This book has no diagram yet.");
  return { lead, block };
}

/**
 * Changes the lead diagram in the background. The old diagram stays playable
 * while the model works and when it fails (the reason goes on the lead).
 */
async function changeLead(
  bookId: string,
  providerId: string | undefined,
  label: string,
  work: (book: schema.Book, provider: types.Provider, signal: AbortSignal, onActivity: (t: string) => void) => Promise<(b: schema.Book) => void>,
): Promise<schema.Book> {
  if (running.has(bookId)) throw new Error("This book is busy. Try again when it finishes.");
  const book = store.get(bookId);
  if (!book) throw new Error(`no book "${bookId}"`);
  leadScene(book);
  const provider = await providers.pick(providerId || book.provider || undefined);
  const controller = new AbortController();
  running.set(bookId, controller);
  const started = store.update(bookId, (b) => {
    const lead = leadOf(b)!;
    lead.status = "writing";
    lead.error = undefined;
    if (!b.provider) b.provider = provider.id;
    b.progress.push({ at: now(), text: label });
  });
  void (async () => {
    try {
      const apply = await work(store.get(bookId)!, provider, controller.signal, (t) => log(bookId, t));
      store.update(bookId, (b) => {
        history.snapshot(b, leadOf(b)!.id, label);
        apply(b);
        history.refreshHashes(b, leadOf(b)!);
        leadOf(b)!.status = "done";
        b.progress.push({ at: now(), text: "Diagram updated" });
      });
    } catch (e) {
      const message = controller.signal.aborted ? "Stopped." : (e as Error).message;
      store.update(bookId, (b) => {
        const lead = leadOf(b);
        if (lead) {
          lead.status = "done";
          lead.error = message;
        }
        b.progress.push({ at: now(), text: `Failed: ${message}` });
      });
    } finally {
      running.delete(bookId);
    }
  })();
  return started;
}

/** Sets the lead's intro paragraph, adding one when there was none. */
function setIntro(lead: schema.Chapter, md: string): void {
  if (!md.trim()) return;
  const intro = lead.blocks.find((x) => x.type === "markdown");
  if (intro && intro.type === "markdown") intro.md = md.trim();
  else lead.blocks.unshift({ id: blocks.newId("md"), type: "markdown", md: md.trim() });
}

/**
 * Asks a model to write teaching narration for an imported diagram, keeping its structure.
 *
 * @throws Error when the book has no diagram, is busy, or no provider is available.
 */
export function narrateLead(bookId: string, opts: { provider?: string } = {}): Promise<schema.Book> {
  return changeLead(bookId, opts.provider, "Writing the narration", async (book, provider, signal, onActivity) => {
    const { block } = leadScene(book);
    const scene = block.scene;
    const stepIds = new Set([...scene.steps, ...(scene.branches ?? []).flatMap((b) => b.steps)].map((s) => s.id));
    const { value, costUsd } = await callJson({
      provider,
      prompt: prompts.narratePrompt({ scene: JSON.stringify(scene), context: book.origin ? ORIGIN_CONTEXT[book.origin] : "", level: book.level, language: book.language }),
      signal,
      onActivity,
      check: (raw) => {
        const r = NarrateReply.safeParse(raw);
        if (!r.success) return { fatal: [blocks.shapeProblem('{"title","intro","actors","steps"}', r.error)] };
        const missing = [...stepIds].filter((s) => !r.data.steps.some((x) => x.id === s));
        return { value: r.data, fatal: missing.length > stepIds.size / 2 ? [`narration is missing for steps: ${missing.join(", ")}`] : [] };
      },
    });
    return (b) => {
      const { lead, block: current } = leadScene(b);
      const byId = new Map(value.steps.map((s) => [s.id, s]));
      const actorIds = new Set(current.scene.actors.map((a) => a.id));
      const apply = (s: schema.Step): schema.Step => {
        const n = byId.get(s.id);
        if (!n) return s;
        return {
          ...s,
          narration: n.narration,
          payload: s.payload ?? (n.payload ? n.payload.slice(0, schema.MAX_PAYLOAD_CHARS) : undefined),
          state: n.state?.filter((c) => actorIds.has(c.actor)) ?? s.state,
        };
      };
      current.scene = {
        ...current.scene,
        title: value.title || current.scene.title,
        actors: current.scene.actors.map((a) => ({ ...a, note: value.actors.find((x) => x.id === a.id)?.note ?? a.note })),
        steps: current.scene.steps.map(apply),
        branches: current.scene.branches?.map((br) => ({ ...br, steps: br.steps.map(apply) })),
      };
      if (value.title) {
        if (!b.titleByReader && !b.titleSettled) b.title = value.title;
        lead.title = value.title;
      }
      setIntro(lead, value.intro);
      b.costUsd += costUsd;
    };
  });
}

/**
 * Changes the lead diagram by an instruction ("add a cache-miss branch").
 *
 * @throws Error on an empty instruction, a book with no diagram, or a busy book.
 */
export function editLead(bookId: string, instruction: string, opts: { provider?: string } = {}): Promise<schema.Book> {
  const text = instruction.trim();
  if (!text) return Promise.reject(new Error("Say what to change."));
  return changeLead(bookId, opts.provider, `Changing: ${text}`, async (book, provider, signal, onActivity) => {
    const { block } = leadScene(book);
    const { value, costUsd } = await callJson({
      provider,
      prompt: prompts.editScenePrompt({ scene: JSON.stringify(block.scene), instruction: text, language: book.language }),
      signal,
      onActivity,
      check: (raw) => {
        const r = z.object({ title: z.string().optional(), intro: z.string().optional(), scene: z.unknown() }).safeParse(raw);
        if (!r.success) return { fatal: [blocks.shapeProblem('{"title","intro","scene"}', r.error)] };
        const checked = blocks.checkScene(r.data.scene, citable(book), book.repo?.root);
        return { value: checked.scene ? { ...r.data, scene: checked.scene } : undefined, fatal: checked.fatal };
      },
    });
    return (b) => {
      const { lead, block: current } = leadScene(b);
      current.scene = value.scene;
      lead.title = value.scene.title;
      if (value.intro) setIntro(lead, value.intro);
      keepCitedSteps(b, lead.blocks);
      b.costUsd += costUsd;
    };
  });
}
