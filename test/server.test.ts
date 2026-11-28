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
    const created = await call("POST", "/api/books", { mode: "topic", prompt: "how login works", level: "beginner" });
    expect(created.status).toBe(200);
    const id = created.data.book.id as string;
    const book = await until(async () => {
      const r = await call("GET", `/api/books/${id}`);
      return r.data.book.status === "ready" ? r.data.book : undefined;
    });
    expect(book.chapters).toHaveLength(2);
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
    expect(list.data.books[0]).toMatchObject({ id, chapterCount: 2, sceneCount: 2, noteCount: 1 });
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
});
