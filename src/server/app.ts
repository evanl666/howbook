/** The HowBook HTTP API and the web app, served on localhost only. */
import * as fs from "node:fs";
import * as path from "node:path";
import * as url from "node:url";
import * as hono from "hono";
import * as honoStreaming from "hono/streaming";
import * as z from "zod";
import * as review from "../shared/review";
import * as schema from "../shared/schema";
import * as tagLib from "../shared/tags";
import * as exporter from "./export";
import * as library from "./library";
import * as blocks from "./pipeline/blocks";
import * as history from "./pipeline/history";
import * as flowPipeline from "./pipeline/flow";
import * as generate from "./pipeline/generate";
import * as refine from "./pipeline/refine";
import * as search from "./search";
import * as providers from "./providers/index";
import * as repoTools from "./repoTools";
import * as sessions from "./sessions";
import * as share from "./share";
import * as store from "./store";

/** Biggest request body: a large HAR or pasted document fits, a mistake does not take the server down. */
export const MAX_BODY_BYTES = 25 * 1024 * 1024;
/** Lines a code drawer may load at once. */
export const MAX_SNIPPET_LINES = 400;
/** Sessions the picker lists: about a month of steady use, more than anyone scrolls. */
export const SESSION_LIST_LIMIT = 60;
/** A comment line keeps idle event streams open through proxies and sleeping laptops. */
export const SSE_KEEPALIVE_MS = 20_000;

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

function webRoot(): string | undefined {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  return [path.join(here, "web"), path.join(here, "..", "web"), path.join(here, "..", "..", "dist", "web")].find((p) => fs.existsSync(path.join(p, "index.html")));
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

function fail(c: hono.Context, message: string, status: 400 | 404 | 409 | 500 | 502 = 400, code?: string) {
  return c.json({ error: message, ...(code ? { code } : {}) }, status);
}

async function body<T>(c: hono.Context, shape: z.ZodType<T>): Promise<T> {
  const raw: unknown = await c.req.json().catch(() => {
    throw new HttpError("The request body is not JSON.");
  });
  const parsed = shape.safeParse(raw);
  if (!parsed.success) throw new HttpError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502 = 400,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Runs a library change, turning its refusals into HTTP errors. */
function shelve<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof library.LibraryError) throw new HttpError(e.message, e.status);
    throw e;
  }
}

function needBook(id: string): schema.Book {
  const book = store.get(id);
  if (!book) throw new HttpError("No such book.", 404);
  return book;
}

function needFlow(id: string): schema.Flow {
  const flow = store.flows.get(id);
  if (!flow) throw new HttpError("No such flow.", 404);
  return flow;
}

function findBlock(book: schema.Book, anchor: schema.Anchor): schema.Block | undefined {
  return book.chapters.find((c) => c.id === anchor.chapterId)?.blocks.find((b) => b.id === anchor.blockId);
}

/** Every scene block in a book: chapters, then answers to questions. */
function findScene(book: schema.Book, blockId: string): schema.Scene | undefined {
  for (const list of [...book.chapters.map((ch) => ch.blocks), ...book.threads.map((t) => t.answer)]) {
    const b = list.find((x) => x.id === blockId);
    if (b?.type === "scene") return b.scene;
  }
  return undefined;
}

/** Runs a share step and turns its failure into a one-line 400 (or 502 when GitHub fails). */
async function shared<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof share.ShareError) throw new HttpError(e.message, /GitHub/.test(e.message) ? 502 : 400);
    throw e;
  }
}

function download(c: hono.Context, html: string, title: string) {
  const name = exporter.fileName(title);
  c.header("Content-Type", "text/html; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="howbook.html"; filename*=UTF-8''${encodeURIComponent(name)}`);
  return c.body(html);
}

/** Streams every saved version of a document as server-sent events until the client leaves. */
function live<T>(c: hono.Context, collection: store.Collection<T & { id: string; updatedAt: string }>, id: string, key: string) {
  return honoStreaming.streamSSE(c, async (stream) => {
    const first = collection.get(id);
    if (!first) {
      await stream.writeSSE({ event: "error", data: JSON.stringify({ message: "not found" }) });
      return;
    }
    await stream.writeSSE({ data: JSON.stringify({ [key]: first }) });
    let pending: Promise<unknown> = Promise.resolve();
    const unsubscribe = collection.subscribe(id, (doc) => {
      pending = pending.then(() => stream.writeSSE({ data: JSON.stringify({ [key]: doc }) })).catch(() => undefined);
    });
    const keepalive = setInterval(() => {
      pending = pending.then(() => stream.write(": keepalive\n\n")).catch(() => undefined);
    }, SSE_KEEPALIVE_MS);
    await new Promise<void>((resolve) => stream.onAbort(resolve));
    clearInterval(keepalive);
    unsubscribe();
  });
}

const NewBookBody = z.object({
  mode: schema.BookMode,
  prompt: z.string().default(""),
  material: z.string().optional(),
  repoRoot: z.string().optional(),
  url: z.string().optional(),
  pdf: z.object({ name: z.string(), data: z.string() }).optional(),
  sessionFile: z.string().optional(),
  sessionAgent: schema.AgentKind.optional(),
  diagram: z.object({ format: z.enum(["mermaid", "trace", "json"]), text: z.string() }).optional(),
  depth: z.enum(["quick", "full"]).optional(),
  /** auto: read from the request; intermediate when it says nothing. */
  level: z.union([schema.Level, z.literal("auto")]).default("auto"),
  knows: z.string().optional(),
  language: z.string().optional(),
  length: z.enum(["short", "standard", "deep"]).optional(),
  web: z.boolean().optional(),
  provider: z.string().optional(),
});

const NewFlowBody = z.object({
  kind: z.enum(["ai", "mermaid", "trace", "json"]),
  text: z.string(),
  level: schema.Level.optional(),
  language: z.string().optional(),
  web: z.boolean().optional(),
  provider: z.string().optional(),
});

const TagList = z.array(z.string()).max(tagLib.MAX_TAGS * 2);
const NoteBody = z.object({ anchor: schema.Anchor, kind: schema.NoteKind, text: z.string().default(""), tags: TagList.optional() });
const NotePatch = z.object({
  text: z.string().optional(),
  done: z.boolean().optional(),
  kind: schema.NoteKind.optional(),
  grade: z.enum(["again", "good", "easy"]).optional(),
  tags: TagList.optional(),
  /** The reader says the note still fits the changed text: it stops being flagged. */
  confirm: z.boolean().optional(),
});

/** Builds the app. Exported for tests, which call `app.request` directly. */
export function createApp(): hono.Hono {
  const app = new hono.Hono();

  // A local server is still reachable from web pages the user visits: refuse other hosts and origins.
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    if (!LOCAL_HOSTS.test(host)) return c.text("HowBook only answers on localhost.", 403);
    const origin = c.req.header("origin");
    if (origin && c.req.method !== "GET" && !LOCAL_HOSTS.test(new URL(origin).host)) return c.text("Cross-site request refused.", 403);
    const length = Number(c.req.header("content-length") ?? 0);
    if (length > MAX_BODY_BYTES) return c.text("Request too large.", 413);
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return fail(c, err.message, err.status, err.code);
    return fail(c, err.message || "Something went wrong.", 500);
  });

  app.get("/api/providers", async (c) => c.json({ providers: await providers.statuses() }));

  /** Runs a change; what it refuses (busy, gone, changed meanwhile) answers 409 with its reason. */
  const conflict = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const code = e instanceof history.ChangedSinceError ? "changed-since" : e instanceof refine.StaleEditError ? "stale-edit" : undefined;
      throw new HttpError((e as Error).message, 409, code);
    }
  };

  // Books
  app.get("/api/books", (c) => c.json({ books: store.list() }));
  app.post("/api/books", async (c) => {
    const input = await body(c, NewBookBody);
    try {
      return c.json({ book: await generate.createBook(input) });
    } catch (e) {
      throw new HttpError((e as Error).message);
    }
  });
  app.get("/api/books/:id", (c) => c.json({ book: needBook(c.req.param("id")) }));
  app.get("/api/books/:id/events", (c) => live(c, store.books, c.req.param("id"), "book"));
  app.delete("/api/books/:id", (c) => {
    needBook(c.req.param("id"));
    generate.cancel(c.req.param("id"));
    return c.json({ ok: true, trash: shelve(() => library.trashItem("book", c.req.param("id"))) });
  });
  app.patch("/api/books/:id", async (c) => {
    const patch = await body(c, z.object({ title: z.string().optional(), subtitle: z.string().optional(), tags: TagList.optional() }));
    needBook(c.req.param("id"));
    if (patch.title !== undefined && !patch.title.trim()) throw new HttpError("A book needs a title.");
    return c.json({
      book: store.update(c.req.param("id"), (b) => {
        if (patch.title !== undefined) {
          b.title = patch.title.trim();
          b.titleByReader = true;
        }
        if (patch.subtitle !== undefined) b.subtitle = patch.subtitle.trim();
        if (patch.tags) b.tags = tagLib.cleanTags(patch.tags);
      }),
    });
  });
  app.patch("/api/books/:id/chapters/:chapterId", async (c) => {
    const patch = await body(c, z.object({ title: z.string().optional(), tags: TagList.optional() }));
    needBook(c.req.param("id"));
    if (patch.title !== undefined && !patch.title.trim()) throw new HttpError("A chapter needs a title.");
    return c.json({
      book: await conflict(() =>
        store.update(c.req.param("id"), (b) => {
          const ch = b.chapters.find((x) => x.id === c.req.param("chapterId"));
          if (!ch) throw new Error("That chapter no longer exists.");
          if (patch.title !== undefined) {
            ch.title = patch.title.trim();
            // An unwritten chapter is written from its plan, so the plan follows the new title.
            if (ch.status !== "done" && ch.plan) ch.plan = ch.plan.replace(/^Title: .*$/m, `Title: ${ch.title}`);
          }
          if (patch.tags) ch.tags = tagLib.cleanTags(patch.tags);
        }),
      ),
    });
  });
  app.post("/api/books/:id/chapters", async (c) => {
    const input = await body(c, z.object({ title: z.string(), goal: z.string().optional(), after: z.string().optional() }));
    needBook(c.req.param("id"));
    return c.json({ book: await conflict(() => generate.addChapter(c.req.param("id"), input)) });
  });
  app.delete("/api/books/:id/chapters/:chapterId", async (c) => {
    needBook(c.req.param("id"));
    return c.json({ book: await conflict(() => generate.dropChapter(c.req.param("id"), c.req.param("chapterId"))) });
  });
  app.post("/api/books/:id/retry", async (c) => {
    try {
      return c.json({ book: await generate.retry(c.req.param("id")) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  app.post("/api/books/:id/grow", async (c) => {
    const input = await body(c, z.object({ length: z.enum(["short", "standard", "deep"]).optional(), provider: z.string().optional() }));
    needBook(c.req.param("id"));
    try {
      return c.json({ book: await generate.grow(c.req.param("id"), input) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  app.post("/api/books/:id/lead/narrate", async (c) => {
    const input = await body(c, z.object({ provider: z.string().optional() }));
    needBook(c.req.param("id"));
    try {
      return c.json({ book: await generate.narrateLead(c.req.param("id"), input) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  app.post("/api/books/:id/lead/edit", async (c) => {
    const input = await body(c, z.object({ instruction: z.string(), provider: z.string().optional() }));
    needBook(c.req.param("id"));
    try {
      return c.json({ book: await generate.editLead(c.req.param("id"), input.instruction, input) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  // Changing a finished book: one part, a chapter, by hand; keeping, undoing.
  app.post("/api/books/:id/blocks/:blockId/refine", async (c) => {
    const input = await body(
      c,
      z.object({
        chapterId: z.string(),
        action: schema.RefineAction,
        instruction: z.string().optional(),
        quote: z.string().optional(),
        stepId: z.string().optional(),
        provider: z.string().optional(),
      }),
    );
    needBook(c.req.param("id"));
    return c.json({ book: await conflict(() => refine.refineBlock(c.req.param("id"), { ...input, blockId: c.req.param("blockId") })) });
  });
  app.patch("/api/books/:id/blocks/:blockId", async (c) => {
    const input = await body(
      c,
      z.object({
        chapterId: z.string(),
        md: z.string().optional(),
        title: z.string().optional(),
        code: z.string().optional(),
        stepId: z.string().optional(),
        label: z.string().optional(),
        narration: z.string().optional(),
        kept: z.boolean().optional(),
        baseHash: z.string().optional(),
      }),
    );
    needBook(c.req.param("id"));
    const blockId = c.req.param("blockId");
    if (input.kept !== undefined) return c.json({ book: await conflict(() => refine.keepBlock(c.req.param("id"), input.chapterId, blockId, input.kept!)) });
    return c.json({ book: await conflict(() => refine.editBlock(c.req.param("id"), { ...input, blockId })) });
  });
  app.delete("/api/books/:id/blocks/:blockId", async (c) => {
    needBook(c.req.param("id"));
    const chapterId = c.req.query("chapterId") ?? "";
    return c.json({ book: await conflict(() => refine.deleteBlock(c.req.param("id"), chapterId, c.req.param("blockId"))) });
  });
  app.post("/api/books/:id/chapters/:chapterId/revise", async (c) => {
    const input = await body(c, z.object({ instruction: z.string(), provider: z.string().optional() }));
    needBook(c.req.param("id"));
    return c.json({ book: await conflict(() => refine.reviseChapter(c.req.param("id"), c.req.param("chapterId"), input.instruction, input)) });
  });
  const Part = z.object({ chapterId: z.string(), blockId: z.string().optional() });
  app.post("/api/books/:id/revising/dismiss", async (c) => {
    const input = await body(c, Part);
    needBook(c.req.param("id"));
    return c.json({ book: refine.dismiss(c.req.param("id"), input.chapterId, input.blockId) });
  });
  app.post("/api/books/:id/revising/stop", async (c) => {
    const input = await body(c, Part);
    needBook(c.req.param("id"));
    return c.json({ book: refine.stop(c.req.param("id"), input.chapterId, input.blockId) });
  });
  app.post("/api/books/:id/revising/retry", async (c) => {
    const input = await body(c, Part);
    needBook(c.req.param("id"));
    return c.json({ book: await conflict(() => refine.retry(c.req.param("id"), input.chapterId, input.blockId)) });
  });
  app.post("/api/books/:id/versions/:vid/restore", async (c) => {
    const raw = await c.req.text();
    const input = z.object({ whole: z.boolean().optional() }).parse(raw ? JSON.parse(raw) : {});
    needBook(c.req.param("id"));
    return c.json({ book: await conflict(() => refine.restore(c.req.param("id"), c.req.param("vid"), input)) });
  });
  app.get("/api/search", (c) => c.json({ hits: search.search(c.req.query("q") ?? "") }));
  app.post("/api/books/:id/cancel", (c) => c.json({ ok: generate.cancel(c.req.param("id")) }));

  app.post("/api/books/:id/ask", async (c) => {
    const input = await body(c, z.object({ anchor: schema.Anchor, question: z.string().default(""), action: schema.AskAction.default("custom"), parentId: z.string().nullish() }));
    needBook(c.req.param("id"));
    try {
      return c.json(await generate.ask(c.req.param("id"), input));
    } catch (e) {
      throw new HttpError((e as Error).message);
    }
  });
  app.post("/api/books/:id/threads/:tid/merge", (c) => {
    needBook(c.req.param("id"));
    try {
      return c.json({ book: generate.mergeThread(c.req.param("id"), c.req.param("tid")) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  app.delete("/api/books/:id/threads/:tid", (c) => {
    needBook(c.req.param("id"));
    const tid = c.req.param("tid");
    return c.json({
      book: store.update(c.req.param("id"), (b) => {
        // Removing a question removes the follow-ups under it too.
        const gone = new Set([tid]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const t of b.threads) if (t.parentId && gone.has(t.parentId) && !gone.has(t.id)) (gone.add(t.id), (grew = true));
        }
        b.threads = b.threads.filter((t) => !gone.has(t.id));
      }),
    });
  });

  app.post("/api/books/:id/notes", async (c) => {
    const input = await body(c, NoteBody);
    const book = needBook(c.req.param("id"));
    const block = findBlock(book, input.anchor);
    const due = input.kind === "card" ? { due: new Date().toISOString() } : undefined;
    const note: schema.Note = {
      id: blocks.newId("n"),
      anchor: input.anchor,
      kind: input.kind,
      text: input.text,
      blockHash: block ? blocks.blockHash(block) : undefined,
      createdAt: new Date().toISOString(),
      tags: tagLib.cleanTags(input.tags ?? []),
      reviewDue: due?.due,
      reviewInterval: due ? 0 : undefined,
    };
    const saved = store.update(book.id, (b) => void b.notes.push(note));
    if (note.kind === "card") void generate.writeCard(book.id, note.id);
    return c.json({ note, book: saved });
  });
  app.patch("/api/books/:id/notes/:nid", async (c) => {
    const patch = await body(c, NotePatch);
    const book = needBook(c.req.param("id"));
    if (!book.notes.some((n) => n.id === c.req.param("nid"))) throw new HttpError("No such note.", 404);
    return c.json({
      book: store.update(book.id, (b) => {
        const n = b.notes.find((x) => x.id === c.req.param("nid"))!;
        if (patch.text !== undefined) n.text = patch.text;
        if (patch.done !== undefined) n.done = patch.done;
        if (patch.tags) n.tags = tagLib.cleanTags(patch.tags);
        if (patch.kind) {
          n.kind = patch.kind;
          if (patch.kind === "card" && !n.reviewDue) n.reviewDue = new Date().toISOString();
        }
        if (patch.grade) {
          const next = review.schedule(n.reviewInterval, patch.grade);
          n.reviewInterval = next.interval;
          n.reviewDue = next.due;
        }
        // Re-saving a note's text, or saying it still fits, confirms it against the current block.
        const block = findBlock(b, n.anchor);
        if (block && (patch.text !== undefined || patch.confirm)) n.blockHash = blocks.blockHash(block);
      }),
    });
  });
  app.delete("/api/books/:id/notes/:nid", (c) => {
    needBook(c.req.param("id"));
    return c.json({ book: store.update(c.req.param("id"), (b) => void (b.notes = b.notes.filter((n) => n.id !== c.req.param("nid")))) });
  });

  app.get("/api/books/:id/file", (c) => {
    const book = needBook(c.req.param("id"));
    // An imported copy has no repository on this computer (its root is cleared).
    if (!book.repo?.root) throw new HttpError("This book has no repository on this computer.");
    const file = c.req.query("path") ?? "";
    const start = Math.max(1, Number(c.req.query("start") ?? 1));
    const end = Math.min(Number(c.req.query("end") ?? start + MAX_SNIPPET_LINES - 1), start + MAX_SNIPPET_LINES - 1);
    const total = repoTools.lineCount(book.repo.root, file);
    if (total === undefined) throw new HttpError("That file is not in the repository (any more).", 404);
    return c.json({ file, start, end: Math.min(end, total), total, text: repoTools.readLines(book.repo.root, file, start, end) });
  });

  // Sharing: one HTML file, or a secret-gist link; personal parts only when asked for.
  app.get("/api/books/:id/export", (c) => {
    const book = needBook(c.req.param("id"));
    return download(c, share.shareHtml(book, share.options(c.req.query())), book.title);
  });
  app.get("/api/share/status", async (c) => c.json({ gh: await share.ghStatus(), viewer: share.viewerUrl() }));
  app.post("/api/books/:id/publish", async (c) => {
    const opts = share.options(await body(c, z.record(z.string(), z.unknown())));
    const book = needBook(c.req.param("id"));
    const published = await shared(() => share.publish(book, opts));
    return c.json({ book: store.update(book.id, (b) => void (b.published = published)) });
  });
  app.delete("/api/books/:id/publish", async (c) => {
    const book = needBook(c.req.param("id"));
    if (book.published) await shared(() => share.unpublish(book.published!.gistId));
    return c.json({ book: store.update(book.id, (b) => void (b.published = undefined)) });
  });
  app.post("/api/import", async (c) => {
    const input = await body(c, z.object({ html: z.string().optional(), link: z.string().optional() }));
    if (!input.html && !input.link) throw new HttpError("Drop a shared .html file or paste a share link.");
    const data = await shared(async () => (input.html ? share.readShared(input.html) : await share.fetchShared(input.link!)));
    return c.json({ book: store.save(share.toLocalBook(data, input.link)) });
  });

  // One diagram on its own, as a page anyone can open: the shareable part of a book.
  app.get("/api/books/:id/scenes/:blockId/export", (c) => {
    const book = needBook(c.req.param("id"));
    const scene = findScene(book, c.req.param("blockId"));
    if (!scene) throw new HttpError("No such diagram.", 404);
    const lead = generate.leadOf(book);
    const isLead = lead?.blocks.some((b) => b.id === c.req.param("blockId"));
    const intro = isLead ? lead!.blocks.find((b) => b.type === "markdown") : undefined;
    const flow: schema.Flow = {
      id: book.id,
      schemaVersion: 1,
      origin: book.origin ?? "ai",
      prompt: book.prompt,
      title: scene.title,
      intro: intro?.type === "markdown" ? intro.md : scene.caption ?? "",
      status: "ready",
      progress: [],
      scene,
      sources: book.sources,
      level: book.level,
      language: book.language,
      provider: book.provider,
      costUsd: 0,
      createdAt: book.createdAt,
      updatedAt: book.updatedAt,
    };
    return download(c, exporter.exportHtml({ kind: "flow", flow: share.shareableFlow(flow) }), scene.title);
  });

  // Coding-agent sessions on this computer, for walkthroughs.
  app.get("/api/sessions", async (c) => c.json({ sessions: await sessions.listSessionsAsync({ limit: SESSION_LIST_LIMIT, cwd: c.req.query("cwd") || undefined }) }));

  app.get("/api/review", (c) => {
    const nowIso = new Date().toISOString();
    const all = c.req.query("all") === "1";
    let upcoming = 0;
    const cards: { bookId: string; bookTitle: string; note: schema.Note; chapterTitle: string; context: string }[] = [];
    for (const s of store.list()) {
      const book = store.get(s.id);
      if (!book) continue;
      for (const n of book.notes) {
        if (n.kind !== "card" || !n.reviewDue) continue;
        if (n.reviewDue > nowIso) {
          upcoming++;
          if (!all) continue;
        }
        const chapter = book.chapters.find((ch) => ch.id === n.anchor.chapterId);
        const block = findBlock(book, n.anchor);
        cards.push({ bookId: book.id, bookTitle: book.title, note: n, chapterTitle: chapter?.title ?? "", context: block ? review.cardContext(generate.blockText(block, n.anchor.stepId), n.anchor.quote) : "" });
      }
    }
    return c.json({ cards, upcoming });
  });

  // Flows
  app.get("/api/flows", (c) =>
    c.json({
      flows: store.flows.all().map((f) => ({ id: f.id, title: f.title, origin: f.origin, status: f.status, updatedAt: f.updatedAt, steps: f.scene?.steps.length ?? 0, actors: f.scene?.actors.length ?? 0 })),
    }),
  );
  app.post("/api/flows", async (c) => {
    const input = await body(c, NewFlowBody);
    try {
      switch (input.kind) {
        case "ai":
          return c.json({ flow: await flowPipeline.fromPrompt({ prompt: input.text, level: input.level, language: input.language, web: input.web, provider: input.provider }) });
        case "mermaid":
          return c.json({ flow: flowPipeline.fromMermaid(input.text) });
        case "trace":
          return c.json({ flow: flowPipeline.fromTrace(input.text) });
        case "json":
          return c.json({ flow: flowPipeline.fromJson(input.text) });
      }
    } catch (e) {
      throw new HttpError((e as Error).message);
    }
  });
  app.get("/api/flows/:id", (c) => c.json({ flow: needFlow(c.req.param("id")) }));
  app.get("/api/flows/:id/events", (c) => live(c, store.flows, c.req.param("id"), "flow"));
  app.delete("/api/flows/:id", (c) => {
    needFlow(c.req.param("id"));
    return c.json({ ok: true, trash: shelve(() => library.trashItem("flow", c.req.param("id"))) });
  });
  app.patch("/api/flows/:id", async (c) => {
    const patch = await body(c, z.object({ title: z.string().min(1).optional(), intro: z.string().optional() }));
    needFlow(c.req.param("id"));
    return c.json({ flow: store.flows.update(c.req.param("id"), (f) => ({ ...f, ...patch })) });
  });
  app.post("/api/flows/:id/narrate", async (c) => {
    const input = await body(c, z.object({ provider: z.string().optional(), level: schema.Level.optional(), language: z.string().optional() }));
    needFlow(c.req.param("id"));
    try {
      return c.json({ flow: await flowPipeline.narrate(c.req.param("id"), input) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  app.post("/api/flows/:id/edit", async (c) => {
    const input = await body(c, z.object({ instruction: z.string(), provider: z.string().optional() }));
    needFlow(c.req.param("id"));
    try {
      return c.json({ flow: await flowPipeline.edit(c.req.param("id"), input.instruction, input.provider) });
    } catch (e) {
      throw new HttpError((e as Error).message, 409);
    }
  });
  app.get("/api/flows/:id/export", (c) => {
    const flow = needFlow(c.req.param("id"));
    return download(c, exporter.exportHtml({ kind: "flow", flow: share.shareableFlow(flow) }), flow.title);
  });

  // Library: folders, where each book sits, and undoable deletes
  app.get("/api/library", (c) => c.json(library.view()));
  app.post("/api/folders", async (c) => {
    const input = await body(c, z.object({ name: z.string(), parent: z.string().nullable().optional() }));
    return c.json({ folder: shelve(() => library.createFolder(input.name, input.parent ?? null)) });
  });
  app.patch("/api/folders/:id", async (c) => {
    const patch = await body(c, z.object({ name: z.string().optional(), parent: z.string().nullable().optional(), collapsed: z.boolean().optional() }));
    return c.json({ folder: shelve(() => library.updateFolder(c.req.param("id"), patch)) });
  });
  app.delete("/api/folders/:id", (c) => {
    const contents = c.req.query("contents") ?? "keep";
    if (contents !== "keep" && contents !== "delete") throw new HttpError('contents must be "keep" or "delete".');
    return c.json(shelve(() => library.deleteFolder(c.req.param("id"), contents, (kind, id) => kind === "book" && generate.cancel(id))));
  });
  app.post("/api/library/move", async (c) => {
    const input = await body(c, z.object({ kind: library.ItemKind, id: z.string(), folder: z.string().nullable() }));
    shelve(() => library.move(input.kind, input.id, input.folder));
    return c.json(library.view());
  });
  app.post("/api/trash/:id/restore", (c) => c.json(shelve(() => library.restore(c.req.param("id")))));

  app.all("/api/*", (c) => fail(c, "Unknown API route.", 404));

  // The web app: static files, and index.html for every client-side route.
  app.get("*", (c) => {
    const root = webRoot();
    if (!root) return c.text("The web app is not built. Run `npm run build`, or `npm run dev` while developing.", 500);
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    const full = path.resolve(root, rel);
    if (rel && full.startsWith(root + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      c.header("Content-Type", MIME[path.extname(full)] ?? "application/octet-stream");
      if (rel.startsWith("assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
      return c.body(fs.readFileSync(full));
    }
    c.header("Content-Type", MIME[".html"]!);
    return c.body(fs.readFileSync(path.join(root, "index.html")));
  });

  return app;
}
