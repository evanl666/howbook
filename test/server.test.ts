import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";

const { describe, it, expect, beforeAll, vi } = vitest;

let app: import("hono").Hono;
const H = { host: "localhost:4477", "content-type": "application/json" };

beforeAll(async () => {
  process.env.HOWBOOK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-test-"));
  process.env.HOWBOOK_PROVIDER = "mock";
  const mod = await import("../src/server/app");
  app = mod.createApp();
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = H) {
  const res = await app.request(route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function until<T>(fn: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
}

describe("API with the mock provider", () => {
  it("refuses requests for other hosts and cross-site posts", async () => {
    expect((await app.request("/api/books", { headers: { host: "evil.example" } })).status).toBe(403);
    const res = await app.request("/api/books", { method: "POST", headers: { ...H, origin: "https://evil.example" }, body: "{}" });
    expect(res.status).toBe(403);
  });

  it("writes a topic book end to end, then asks, merges, notes and reviews", async () => {
    const created = await call("POST", "/api/books", { mode: "topic", prompt: "how login works", level: "beginner", depth: "full" });
    expect(created.status).toBe(200);
    const id = created.data.book.id as string;
    const book = await until(async () => {
      const r = await call("GET", `/api/books/${id}`);
      return r.data.book.status === "ready" ? r.data.book : undefined;
    });
    // It opens with the overview diagram, then the planned chapters continue its example.
    expect(book.chapters.map((c: any) => c.kind ?? "chapter")).toEqual(["lead", "chapter", "chapter"]);
    expect(book.chapters.every((c: any) => c.status === "done")).toBe(true);
    const scene = book.chapters[0].blocks.find((b: any) => b.type === "scene");
    expect(scene.scene.branches[0].id).toBe("wrong-password");

    const asked = await call("POST", `/api/books/${id}/ask`, { anchor: { chapterId: book.chapters[0].id, blockId: scene.id, stepId: "s5" }, action: "simpler" });
    expect(asked.status).toBe(200);
    const thread = await until(async () => {
      const r = await call("GET", `/api/books/${id}`);
      const t = r.data.book.threads.find((x: any) => x.id === asked.data.threadId);
      return t.status === "done" ? t : undefined;
    });
    expect(thread.question).toBe("Explain this more simply.");
    expect(thread.followUps.length).toBeGreaterThan(0);

    const merged = await call("POST", `/api/books/${id}/threads/${thread.id}/merge`);
    const blocks = merged.data.book.chapters[0].blocks;
    const at = blocks.findIndex((b: any) => b.id === scene.id);
    expect(blocks[at + 1].type).toBe("callout");
    expect((await call("POST", `/api/books/${id}/threads/${thread.id}/merge`)).status).toBe(409);

    const note = await call("POST", `/api/books/${id}/notes`, { anchor: { chapterId: book.chapters[0].id, blockId: scene.id }, kind: "card", text: "argon2 is slow on purpose" });
    expect(note.data.note.blockHash).toMatch(/^[0-9a-f]{12}$/);
    await vi.waitFor(async () => expect((await call("GET", `/api/books/${id}`)).data.book.notes[0].front).toBe("Why is argon2 slow on purpose?"));
    expect((await call("GET", "/api/review")).data).toMatchObject({ cards: [{ note: { id: note.data.note.id, back: "So each guess costs an attacker real time." } }], upcoming: 0 });
    const graded = await call("PATCH", `/api/books/${id}/notes/${note.data.note.id}`, { grade: "good" });
    expect(graded.data.book.notes[0].reviewInterval).toBe(1);
    expect((await call("GET", "/api/review")).data).toMatchObject({ cards: [], upcoming: 1 });
    expect((await call("GET", "/api/review?all=1")).data.cards).toHaveLength(1);

    const list = await call("GET", "/api/books");
    expect(list.data.books[0]).toMatchObject({ id, chapterCount: 2, sceneCount: 3, noteCount: 1 });
  });

  it("rejects an empty topic with a plain reason", async () => {
    const r = await call("POST", "/api/books", { mode: "topic", prompt: "  " });
    expect(r.status).toBe(400);
    expect(r.data.error).toMatch(/understand/);
  });

  it("serves repository snippets only from inside the repository", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-repo-"));
    fs.writeFileSync(path.join(repo, "main.py"), "print('a')\nprint('b')\n");
    const created = await call("POST", "/api/books", { mode: "repo", repoRoot: repo });
    const id = created.data.book.id;
    const ok = await call("GET", `/api/books/${id}/file?path=main.py&start=2&end=2`);
    expect(ok.data.text).toBe("print('b')");
    expect((await call("GET", `/api/books/${id}/file?path=../../etc/passwd`)).status).toBe(404);
  });

  it("makes flows from AI, Mermaid and traces, then narrates and edits", async () => {
    const ai = await call("POST", "/api/flows", { kind: "ai", text: "how login works" });
    const flow = await until(async () => {
      const r = await call("GET", `/api/flows/${ai.data.flow.id}`);
      return r.data.flow.status === "ready" ? r.data.flow : undefined;
    });
    expect(flow.scene.steps).toHaveLength(7);
    expect(flow.sources[0].id).toBe("s1");

    const mm = await call("POST", "/api/flows", { kind: "mermaid", text: "sequenceDiagram\nAlice->>Bob: hi\nBob-->>Alice: hello" });
    expect(mm.data.flow.status).toBe("ready");
    const narr = await call("POST", `/api/flows/${mm.data.flow.id}/narrate`, {});
    expect(narr.status).toBe(200);
    const narrated = await until(async () => {
      const r = await call("GET", `/api/flows/${mm.data.flow.id}`);
      return r.data.flow.status === "ready" ? r.data.flow : undefined;
    });
    expect(narrated.scene.steps[0].narration).toBe("Narrated s1.");

    const bad = await call("POST", "/api/flows", { kind: "mermaid", text: "pie\n\"a\": 1" });
    expect(bad.status).toBe(400);

    const edited = await call("POST", `/api/flows/${flow.id}/edit`, { instruction: "add a cache" });
    expect(edited.status).toBe(200);
    const after = await until(async () => {
      const r = await call("GET", `/api/flows/${flow.id}`);
      return r.data.flow.status === "ready" ? r.data.flow : undefined;
    });
    expect(after.scene.title).toBe("Edited scene");
  });

  it("refines one part, edits, keeps, revises a chapter and undoes, keeping notes", async () => {
    const created = await call("POST", "/api/books", { mode: "topic", prompt: "how sessions work", level: "beginner", depth: "full" });
    const id = created.data.book.id as string;
    const ready = async () =>
      until(async () => {
        const r = await call("GET", `/api/books/${id}`);
        const b = r.data.book;
        return b.status === "ready" && !b.revising.some((x: any) => !x.error) ? b : undefined;
      });
    let book = await ready();
    const ch = book.chapters[0];
    const target = ch.blocks.find((b: any) => b.type === "markdown");
    const others = book.chapters.flatMap((c: any) => c.blocks).filter((b: any) => b.id !== target.id);
    await call("POST", `/api/books/${id}/notes`, { anchor: { chapterId: ch.id, blockId: target.id, quote: target.md.slice(0, 12) }, kind: "note", text: "mine" });

    const refined = await call("POST", `/api/books/${id}/blocks/${target.id}/refine`, { chapterId: ch.id, action: "simpler" });
    expect(refined.status).toBe(200);
    expect(refined.data.book.revising).toHaveLength(1);
    book = await ready();
    const blocksNow = book.chapters.flatMap((c: any) => c.blocks);
    expect(blocksNow.find((b: any) => b.id === target.id).md).toContain("fingerprint");
    for (const o of others) expect(blocksNow.find((b: any) => b.id === o.id)).toEqual(o);
    expect(book.versions.at(-1).summary).toBe("Said it more simply.");
    expect(book.notes[0].anchor.blockId).toBe(target.id);

    const undone = await call("POST", `/api/books/${id}/versions/${book.versions.at(-1).id}/restore`);
    expect(undone.data.book.chapters[0].blocks.find((b: any) => b.id === target.id).md).toBe(target.md);

    const edited = await call("PATCH", `/api/books/${id}/blocks/${target.id}`, { chapterId: ch.id, md: "Hand-written." });
    expect(edited.data.book.chapters[0].blocks.find((b: any) => b.id === target.id).md).toBe("Hand-written.");
    const empty = await call("PATCH", `/api/books/${id}/blocks/${target.id}`, { chapterId: ch.id, md: "  " });
    expect(empty.status).toBe(409);

    const kept = await call("PATCH", `/api/books/${id}/blocks/${target.id}`, { chapterId: ch.id, kept: true });
    expect(kept.data.book.kept).toEqual([target.id]);
    await call("POST", `/api/books/${id}/chapters/${ch.id}/revise`, { instruction: "focus on sessions" });
    book = await ready();
    expect(book.chapters[0].blocks.map((b: any) => b.md ?? b.type)).toEqual(["Hand-written.", "A new closing paragraph about sessions."]);
    expect(book.notes[0].anchor.blockId).toBe(target.id);

    const removed = await call("DELETE", `/api/books/${id}/blocks/${book.chapters[0].blocks[1].id}?chapterId=${ch.id}`);
    expect(removed.data.book.chapters[0].blocks).toHaveLength(1);
    const noChange = await call("POST", `/api/books/${id}/chapters/${ch.id}/revise`, { instruction: " " });
    expect(noChange.status).toBe(409);

    const hits = await call("GET", "/api/search?q=hand-written");
    expect(hits.data.hits[0]).toMatchObject({ bookId: id, blockId: target.id, kind: "text" });
  });

  it("opens with one playable diagram, then grows into a full book in place", async () => {
    const created = await call("POST", "/api/books", { mode: "topic", prompt: "how cookies work" });
    const id = created.data.book.id as string;
    const quick = await until(async () => {
      const b = (await call("GET", `/api/books/${id}`)).data.book;
      return b.status === "ready" ? b : undefined;
    });
    expect(quick.depth).toBe("quick");
    expect(quick.chapters.map((c: any) => c.kind)).toEqual(["lead"]);
    expect(quick.chapters[0].blocks.map((b: any) => b.type)).toEqual(["markdown", "scene"]);
    const lead = quick.chapters[0];

    expect((await call("POST", `/api/books/${id}/grow`, {})).status).toBe(200);
    const full = await until(async () => {
      const b = (await call("GET", `/api/books/${id}`)).data.book;
      return b.status === "ready" && b.depth === "full" ? b : undefined;
    });
    expect(full.chapters.length).toBeGreaterThan(1);
    expect(full.chapters[0]).toEqual(lead);
    expect((await call("POST", `/api/books/${id}/grow`, {})).status).toBe(409);
  });
});

describe("keeping a knowledge base (bug bash regressions)", () => {
  type Opts = import("../src/server/providers/types").CompleteOptions;
  type Result = import("../src/server/providers/types").CompleteResult;
  let hashOf: (b: any) => string;
  let mockProvider: { complete: (o: Opts) => Promise<Result> };

  beforeAll(async () => {
    const blocksMod = await import("../src/server/pipeline/blocks");
    hashOf = blocksMod.blockHash;
    const providers = await import("../src/server/providers/index");
    mockProvider = providers.all().get("mock") as unknown as typeof mockProvider;
  });

  /** Makes the mock answer prompts containing `match` with `reply` while `fn` runs. */
  async function withReply<T>(match: string, reply: (o: Opts) => Promise<Result>, fn: () => Promise<T>): Promise<T> {
    const original = mockProvider.complete.bind(mockProvider);
    const spy = vi.spyOn(mockProvider, "complete").mockImplementation((o: Opts) => (o.prompt.includes(match) ? reply(o) : original(o)));
    try {
      return await fn();
    } finally {
      spy.mockRestore();
    }
  }
  const json = (v: unknown) => async (): Promise<Result> => ({ text: JSON.stringify(v), costUsd: 0 });

  async function newBook(prompt: string, depth: "full" | "quick" = "full"): Promise<string> {
    return (await call("POST", "/api/books", { mode: "topic", prompt, level: "beginner", depth })).data.book.id as string;
  }
  /** The book once nothing is being written or changed (failed changes may stay listed). */
  const ready = (id: string) =>
    until(async () => {
      const b = (await call("GET", `/api/books/${id}`)).data.book;
      return b.status === "ready" && !b.revising.some((x: any) => !x.error) ? b : undefined;
    });
  const bodyChapter = (b: any) => b.chapters.find((c: any) => c.kind !== "lead");
  const chaptersOf = (b: any) => b.chapters.filter((c: any) => c.kind !== "lead");
  const blockIn = (b: any, blockId: string) => b.chapters.flatMap((c: any) => c.blocks).find((x: any) => x.id === blockId);

  it("tags a book, a chapter and a note; tags survive a refine and a revise and filter search and the library", async () => {
    const id = await newBook("tagging caches");
    let book = await ready(id);
    const ch = bodyChapter(book);
    const target = ch.blocks.find((b: any) => b.type === "markdown");

    expect((await call("PATCH", `/api/books/${id}`, { tags: ["#Infra", "infra", " "] })).data.book.tags).toEqual(["infra"]);
    const chTagged = await call("PATCH", `/api/books/${id}/chapters/${ch.id}`, { tags: ["Basics"] });
    expect(chTagged.data.book.chapters.find((c: any) => c.id === ch.id).tags).toEqual(["basics"]);
    expect((await call("PATCH", `/api/books/${id}/chapters/nope`, { tags: ["x"] })).status).toBe(409);
    const n = await call("POST", `/api/books/${id}/notes`, { anchor: { chapterId: ch.id, blockId: target.id }, kind: "note", text: "remember", tags: ["Exam Prep"] });
    expect(n.data.note.tags).toEqual(["exam-prep"]);
    const later = await call("PATCH", `/api/books/${id}/notes/${n.data.note.id}`, { tags: ["exam-prep", "Week 1"] });
    expect(later.data.book.notes[0].tags).toEqual(["exam-prep", "week-1"]);

    await call("POST", `/api/books/${id}/blocks/${target.id}/refine`, { chapterId: ch.id, action: "simpler" });
    book = await ready(id);
    await call("POST", `/api/books/${id}/chapters/${ch.id}/revise`, { instruction: "shorter" });
    book = await ready(id);
    expect(book.revising).toEqual([]);
    expect(book.tags).toEqual(["infra"]);
    expect(book.chapters.find((c: any) => c.id === ch.id).tags).toEqual(["basics"]);
    expect(book.notes[0].tags).toEqual(["exam-prep", "week-1"]);

    const row = (await call("GET", "/api/books")).data.books.find((b: any) => b.id === id);
    expect(row.tags).toEqual(["infra"]);
    expect(row.innerTags.sort()).toEqual(["basics", "exam-prep", "week-1"]);
    expect((await call("GET", "/api/search?q=%23week-1")).data.hits).toMatchObject([{ bookId: id, kind: "note" }]);
    expect((await call("GET", "/api/search?q=%23basics")).data.hits).toMatchObject([{ bookId: id, kind: "chapter", chapterId: ch.id }]);
  });

  it("undoing an older change puts back only its part, can be redone, and offers the whole chapter when the part changed since", async () => {
    const id = await newBook("undo one part");
    let book = await ready(id);
    const ch = bodyChapter(book);
    const a = ch.blocks.find((b: any) => b.type === "markdown");
    const bId = ch.blocks.find((b: any) => b.type === "callout").id;
    await call("POST", `/api/books/${id}/blocks/${a.id}/refine`, { chapterId: ch.id, action: "simpler" });
    book = await ready(id);
    const vA = book.versions.at(-1);
    await call("POST", `/api/books/${id}/blocks/${bId}/refine`, { chapterId: ch.id, action: "simpler" });
    book = await ready(id);
    const vB = book.versions.at(-1);
    expect(blockIn(book, bId).md).toContain("fingerprint");

    // Undo the older change: A comes back, the later change to B stays.
    book = (await call("POST", `/api/books/${id}/versions/${vA.id}/restore`)).data.book;
    expect(blockIn(book, a.id).md).toBe(a.md);
    expect(blockIn(book, bId).md).toContain("fingerprint");
    expect(book.versions.at(-1)).toMatchObject({ label: `Undid: ${vA.label}`, undid: true });

    // Redo it.
    book = (await call("POST", `/api/books/${id}/versions/${book.versions.at(-1).id}/restore`)).data.book;
    expect(blockIn(book, a.id).md).toContain("fingerprint");
    expect(book.versions.at(-1).label).toBe(`Redid: ${vA.label}`);

    // B edited by hand since: undoing B's AI change alone is refused, with a code the page acts on.
    await call("PATCH", `/api/books/${id}/blocks/${bId}`, { chapterId: ch.id, md: "My own words." });
    const refused = await call("POST", `/api/books/${id}/versions/${vB.id}/restore`);
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("changed-since");
    const whole = await call("POST", `/api/books/${id}/versions/${vB.id}/restore`, { whole: true });
    expect(whole.status).toBe(200);
    expect(blockIn(whole.data.book, bId).type).toBe("callout");
  });

  it("refuses a hand edit made on an older copy of the part", async () => {
    const id = await newBook("stale edits");
    const book = await ready(id);
    const ch = bodyChapter(book);
    const a = ch.blocks.find((b: any) => b.type === "markdown");
    const stale = await call("PATCH", `/api/books/${id}/blocks/${a.id}`, { chapterId: ch.id, md: "Mine.", baseHash: "0123456789ab" });
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe("stale-edit");
    const fresh = await call("PATCH", `/api/books/${id}/blocks/${a.id}`, { chapterId: ch.id, md: "Mine.", baseHash: hashOf(a) });
    expect(fresh.status).toBe(200);
    expect(blockIn(fresh.data.book, a.id).md).toBe("Mine.");
  });

  it("never turns a diagram into text; a failed change keeps what was asked and can be tried again", async () => {
    const id = await newBook("strict diagrams");
    let book = await ready(id);
    const ch = bodyChapter(book);
    const a = ch.blocks.find((b: any) => b.type === "markdown");
    const scene = ch.blocks.find((b: any) => b.type === "scene");
    const textOnly = json({ blocks: [{ type: "markdown", md: "Just words." }], summary: "Done." });

    await withReply("wants one part of chapter", textOnly, async () => {
      await call("POST", `/api/books/${id}/blocks/${a.id}/refine`, { chapterId: ch.id, action: "diagram" });
      book = await ready(id);
      await call("POST", `/api/books/${id}/blocks/${scene.id}/refine`, { chapterId: ch.id, action: "simpler" });
      book = await ready(id);
    });
    const now = book.chapters.find((c: any) => c.id === ch.id);
    expect(now.blocks.map((b: any) => b.type)).toEqual(ch.blocks.map((b: any) => b.type));
    expect(blockIn(book, scene.id)).toEqual(scene);
    expect(book.revising).toHaveLength(2);
    expect(book.revising.find((r: any) => r.blockId === a.id)).toMatchObject({ request: { kind: "block", action: "diagram" } });

    expect((await call("POST", `/api/books/${id}/revising/retry`, { chapterId: ch.id, blockId: a.id })).status).toBe(200);
    book = await ready(id);
    const after = book.chapters.find((c: any) => c.id === ch.id).blocks;
    expect(after[after.findIndex((b: any) => b.id === a.id) + 1].type).toBe("scene");
    expect(book.revising.map((r: any) => r.blockId)).toEqual([scene.id]);
    expect((await call("POST", `/api/books/${id}/revising/retry`, { chapterId: ch.id, blockId: a.id })).status).toBe(409);
  });

  it("rejects a chapter rewrite that drops a part the reader kept", async () => {
    const id = await newBook("kept parts");
    let book = await ready(id);
    const ch = bodyChapter(book);
    const a = ch.blocks.find((b: any) => b.type === "markdown");
    await call("PATCH", `/api/books/${id}/blocks/${a.id}`, { chapterId: ch.id, kept: true });
    await withReply("revised.\n", json({ blocks: [{ type: "markdown", md: "All new." }], summary: "Rewrote it." }), async () => {
      await call("POST", `/api/books/${id}/chapters/${ch.id}/revise`, { instruction: "shorter" });
      book = await ready(id);
    });
    expect(book.chapters.find((c: any) => c.id === ch.id).blocks).toEqual(ch.blocks);
    expect(book.revising).toMatchObject([{ chapterId: ch.id, request: { kind: "chapter", instruction: "shorter" } }]);
    expect(book.revising[0].error).toBeTruthy();
  });

  it("stops a change that hangs, leaving the part as it was", async () => {
    const id = await newBook("stopping");
    let book = await ready(id);
    const ch = bodyChapter(book);
    const a = ch.blocks.find((b: any) => b.type === "markdown");
    const hang = (o: Opts) =>
      new Promise<Result>((_, reject) => o.signal?.addEventListener("abort", () => reject(new Error("Stopped."))));
    await withReply("wants one part of chapter", hang, async () => {
      const started = await call("POST", `/api/books/${id}/blocks/${a.id}/refine`, { chapterId: ch.id, action: "expand" });
      expect(started.data.book.revising).toHaveLength(1);
      expect((await call("POST", `/api/books/${id}/revising/stop`, { chapterId: ch.id, blockId: a.id })).status).toBe(200);
      book = await ready(id);
    });
    expect(book.revising).toEqual([]);
    expect(blockIn(book, a.id)).toEqual(a);
  });

  it("deletes a book while it is written without a crash, hides it, and Undo brings it back stopped", async () => {
    const hang = (o: Opts) => new Promise<Result>((_, reject) => o.signal?.addEventListener("abort", () => reject(new Error("Stopped."))));
    await withReply("", hang, async () => {
      const id = await newBook("deleting mid-write");
      const del = await call("DELETE", `/api/books/${id}`);
      expect(del.data).toMatchObject({ ok: true, trash: expect.stringMatching(/^del-/) });
      await new Promise((r) => setTimeout(r, 20));
      expect((await call("GET", `/api/books/${id}`)).status).toBe(404);
      expect((await call("GET", "/api/books")).data.books.some((b: any) => b.id === id)).toBe(false);
      expect((await call("GET", "/api/search?q=deleting")).data.hits).toEqual([]);
      expect((await call("DELETE", `/api/books/${id}`)).status).toBe(404);

      expect((await call("POST", `/api/trash/${del.data.trash}/restore`)).status).toBe(200);
      const back = (await call("GET", `/api/books/${id}`)).data.book;
      expect(back.status).toBe("error");
      expect((await call("POST", `/api/trash/${del.data.trash}/restore`)).status).toBe(404);
    });
  });

  it("organizes books into nested folders over the API, refusing loops, and undoes a folder delete", async () => {
    const id = await newBook("folders");
    await ready(id);
    const top = (await call("POST", "/api/folders", { name: "Systems" })).data.folder;
    const low = (await call("POST", "/api/folders", { name: "Agents", parent: top.id })).data.folder;
    expect((await call("POST", "/api/folders", { name: " " })).status).toBe(400);
    expect((await call("PATCH", `/api/folders/${top.id}`, { parent: low.id })).status).toBe(409);
    expect((await call("PATCH", `/api/folders/${low.id}`, { name: "AI agents" })).data.folder.name).toBe("AI agents");
    expect((await call("POST", "/api/library/move", { kind: "book", id, folder: low.id })).data.placement[id]).toBe(low.id);
    expect((await call("POST", "/api/library/move", { kind: "book", id: "book-missing", folder: null })).status).toBe(404);
    expect((await call("DELETE", `/api/folders/${top.id}?contents=everything`)).status).toBe(400);

    const gone = await call("DELETE", `/api/folders/${top.id}?contents=delete`);
    expect(gone.data.items).toBe(1);
    expect((await call("GET", `/api/books/${id}`)).status).toBe(404);
    expect((await call("GET", "/api/library")).data.folders.some((f: any) => f.id === top.id || f.id === low.id)).toBe(false);
    await call("POST", `/api/trash/${gone.data.trash}/restore`);
    expect((await call("GET", "/api/library")).data.placement[id]).toBe(low.id);
    expect((await call("GET", `/api/books/${id}`)).data.book.status).toBe("ready");
  });

  it("a note flagged after its text changed can be confirmed as still right", async () => {
    const id = await newBook("confirm notes");
    let book = await ready(id);
    const ch = bodyChapter(book);
    const a = ch.blocks.find((b: any) => b.type === "markdown");
    const n = (await call("POST", `/api/books/${id}/notes`, { anchor: { chapterId: ch.id, blockId: a.id }, kind: "highlight" })).data.note;
    await call("POST", `/api/books/${id}/blocks/${a.id}/refine`, { chapterId: ch.id, action: "simpler" });
    book = await ready(id);
    // A highlight with no quote stays on the block but is flagged: its text changed.
    expect(book.notes[0].blockHash).not.toBe(hashOf(blockIn(book, a.id)));
    const ok = await call("PATCH", `/api/books/${id}/notes/${n.id}`, { confirm: true });
    expect(ok.data.book.notes[0].blockHash).toBe(hashOf(blockIn(ok.data.book, a.id)));
  });

  it("a book the reader renamed keeps its name when it grows; a blank name is refused", async () => {
    const id = await newBook("rename me", "quick");
    await ready(id);
    expect((await call("PATCH", `/api/books/${id}`, { title: "  " })).status).toBe(400);
    expect((await call("PATCH", `/api/books/${id}`, { title: "My cookie notes" })).data.book.title).toBe("My cookie notes");
    await call("POST", `/api/books/${id}/grow`, {});
    const full = await until(async () => {
      const b = (await call("GET", `/api/books/${id}`)).data.book;
      return b.status === "ready" && b.depth === "full" ? b : undefined;
    });
    expect(full.chapters.length).toBeGreaterThan(1);
    expect(full.title).toBe("My cookie notes");
  });

  it("names a topic book with a short title right away and keeps it; the full question stays as the prompt", async () => {
    const question = "how to design an enterprise level agent system, please do some research and walk me through it";
    const original = mockProvider.complete.bind(mockProvider);
    const slowly = (o: Opts) => new Promise<Result>((r) => setTimeout(() => r(original(o)), 80));
    const spy = vi.spyOn(mockProvider, "complete").mockImplementation((o: Opts) =>
      o.prompt.includes("Read what they ask for") ? json({ title: "Designing agent systems" })() : slowly(o),
    );
    try {
      const created = (await call("POST", "/api/books", { mode: "topic", prompt: question, level: "beginner", depth: "full" })).data.book;
      expect(created.title).toBe("How to design an enterprise level agent system");
      const named = await until(async () => {
        const b = (await call("GET", `/api/books/${created.id}`)).data.book;
        return b.title === "Designing agent systems" ? b : undefined;
      });
      expect(named.prompt).toBe(question);
      const done = await ready(created.id);
      expect(done.title).toBe("Designing agent systems");
    } finally {
      spy.mockRestore();
    }
  });

  it("falls back to the research's title when the quick title fails", async () => {
    const id = await withReply("Name the learning book", async () => ({ text: "not json at all", costUsd: 0 }), async () => {
      const id = await newBook("what happens in a login, please explain it step by step");
      await ready(id);
      return id;
    });
    expect((await call("GET", `/api/books/${id}`)).data.book.title).toBe("How login works");
  });

  it("writes a broad request as a whole step-by-step book at once, opening with the overview diagram", async () => {
    const created = await call("POST", "/api/books", { mode: "topic", prompt: "how to design an enterprise agent system, walk me through it step by step", level: "intermediate" });
    expect(created.data.book.depth).toBe("full");
    const book = await ready(created.data.book.id);
    expect([book.broad, book.guide]).toEqual([true, true]);
    expect(book.chapters.map((c: any) => [c.kind ?? "chapter", c.status])).toEqual([["lead", "done"], ["chapter", "done"], ["chapter", "done"]]);
    expect(book.progress[0].text).toContain("step-by-step guide");

    const narrow = await call("POST", "/api/books", { mode: "topic", prompt: "How does TLS work?", level: "intermediate" });
    expect(narrow.data.book.depth).toBe("quick");
    expect((await ready(narrow.data.book.id)).chapters.map((c: any) => c.kind)).toEqual(["lead"]);
  });

  it("keeps writing a broad book when its overview diagram fails", async () => {
    const book = await withReply("wants to SEE how this works", async () => ({ text: "not json at all", costUsd: 0 }), async () => {
      const created = await call("POST", "/api/books", { mode: "topic", prompt: "teach me how to build a search engine", level: "intermediate" });
      return ready(created.data.book.id);
    });
    expect(book.chapters.filter((c: any) => c.status === "done").length).toBe(2);
    expect(book.progress.some((p: any) => p.text.startsWith("Skipped the overview diagram"))).toBe(true);
  });

  it("adds a page a chapter read to the book's sources under the next id", async () => {
    const original = mockProvider.complete.bind(mockProvider);
    const spy = vi.spyOn(mockProvider, "complete").mockImplementation(async (o: Opts) => {
      const r = await original(o);
      if (!o.prompt.includes("You are writing chapter 1 of")) return r;
      const reply = JSON.parse(r.text);
      reply.blocks.unshift({ type: "markdown", md: "Crawlers obey robots.txt [n1]." });
      reply.sources = [{ id: "n1", title: "RFC 9309", url: "https://www.rfc-editor.org/rfc/rfc9309" }];
      return { ...r, text: JSON.stringify(reply) };
    });
    try {
      const book = await ready(await newBook("teach me how to build a search engine"));
      const added = book.sources.find((s: any) => s.url === "https://www.rfc-editor.org/rfc/rfc9309");
      expect(added.id).toMatch(/^s\d+$/);
      expect(chaptersOf(book)[0].blocks[0].md).toBe(`Crawlers obey robots.txt [${added.id}].`);
    } finally {
      spy.mockRestore();
    }
  });

  it("tries a chapter that timed out again at once and tighter, but not one stopped by a usage limit", async () => {
    const original = mockProvider.complete.bind(mockProvider);
    let timeouts = 0;
    const firstTries: string[] = [];
    const spy = vi.spyOn(mockProvider, "complete").mockImplementation(async (o: Opts) => {
      if (o.prompt.includes("You are writing chapter 1 of")) firstTries.push(o.prompt);
      if (o.prompt.includes("You are writing chapter 1 of") && timeouts++ === 0) throw new Error("GitHub Copilot took longer than 12 min and was stopped.");
      if (o.prompt.includes("You are writing chapter 2 of")) throw new Error("You've hit your usage limit. Try again later.");
      return original(o);
    });
    try {
      const book = await ready(await newBook("teach me how to build a search engine"));
      const [first, second] = chaptersOf(book);
      expect(first.status).toBe("done");
      expect(second).toMatchObject({ status: "error", error: expect.stringContaining("usage limit") });
      expect(firstTries[0]).not.toContain("RAN OUT OF TIME");
      expect(firstTries[1]).toContain("RAN OUT OF TIME");
      expect(book.progress.some((p: any) => /^Trying \d+ failed chapter/.test(p.text))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("lets the reader rename, drop and add chapters while the book is written, and add one to a finished book", async () => {
    const original = mockProvider.complete.bind(mockProvider);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const written: string[] = [];
    const book = await withReply(
      "You are writing chapter",
      async (o) => {
        await gate;
        written.push(/YOUR CHAPTER:\n(.*)/.exec(o.prompt)?.[1] ?? "");
        return original(o);
      },
      async () => {
        const id = await newBook("outline edits");
        const planned = await until(async () => {
          const b = (await call("GET", `/api/books/${id}`)).data.book;
          return chaptersOf(b).length === 2 && chaptersOf(b).every((c: any) => c.status === "writing") ? b : undefined;
        });
        const added = (await call("POST", `/api/books/${id}/chapters`, { title: "Cost control", goal: "Budget each tenant" })).data.book;
        const extra = (await call("POST", `/api/books/${id}/chapters`, { title: "Drop me", after: chaptersOf(planned)[0].id })).data.book;
        expect(chaptersOf(extra).map((c: any) => c.title)).toEqual(["The big picture", "Drop me", "Sessions and cookies", "Cost control"]);
        const cost = chaptersOf(added)[2];
        const renamed = (await call("PATCH", `/api/books/${id}/chapters/${cost.id}`, { title: "Cost control and budgets" })).data.book;
        expect(renamed.chapters.find((c: any) => c.id === cost.id).plan).toContain("Title: Cost control and budgets");
        const dropId = chaptersOf(extra)[1].id;
        expect(chaptersOf((await call("DELETE", `/api/books/${id}/chapters/${dropId}`)).data.book).length).toBe(3);
        expect((await call("POST", `/api/books/${id}/chapters`, { title: "  " })).status).toBe(409);
        release();
        return ready(id);
      },
    );
    expect(chaptersOf(book).map((c: any) => [c.title, c.status])).toEqual([
      ["The big picture", "done"],
      ["Sessions and cookies", "done"],
      ["Cost control and budgets", "done"],
    ]);
    expect(written).toContain("Title: Cost control and budgets");
    expect(written.some((w) => w.includes("Drop me"))).toBe(false);
    expect((await call("DELETE", `/api/books/${book.id}/chapters/${chaptersOf(book)[0].id}`)).status).toBe(409);

    const more = await call("POST", `/api/books/${book.id}/chapters`, { title: "Rollout" });
    expect(more.data.book.status).toBe("writing");
    const after = await ready(book.id);
    expect(after.chapters.map((c: any) => c.title).at(-1)).toBe("Rollout");
    expect(after.chapters.at(-1).status).toBe("done");

    const quick = await newBook("a quick one", "quick");
    await ready(quick);
    expect((await call("POST", `/api/books/${quick}/chapters`, { title: "More" })).status).toBe(409);
  });
});
