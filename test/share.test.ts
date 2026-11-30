import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";
import * as links from "../src/shared/links";
import * as schema from "../src/shared/schema";
import * as exporter from "../src/server/export";
import * as gallery from "../src/server/gallery";
import * as share from "../src/server/share";

const { describe, it, expect } = vitest;

const HOME = "/Users/alice";
const AT = "2026-11-29T10:00:00.000Z";

/** A walkthrough book with everything personal a real one gathers: notes, tags, questions, history, local paths. */
function sampleBook(): schema.Book {
  return schema.Book.parse({
    id: "book-1",
    schemaVersion: 1,
    title: "How the login fix was built",
    mode: "session",
    prompt: "why did it touch /Users/alice/work/app/auth.ts?",
    level: "intermediate",
    knows: "I know Express",
    provider: "claude",
    material: "private pasted text",
    session: { agent: "claude", id: "s1", file: "/Users/alice/.claude/projects/app/s1.jsonl", cwd: "/Users/alice/work/app", title: "Fix login", steps: 3, filesWritten: ["/Users/alice/work/app/auth.ts"] },
    repo: { root: "/Users/alice/work/app", name: "app" },
    status: "ready",
    sources: [
      { id: "e1", title: "Step 1: read auth.ts", kind: "session", excerpt: "cat /Users/alice/work/app/.env\nOPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456" },
      { id: "s1", title: "OWASP", url: "https://owasp.org/x", kind: "web", excerpt: "public text" },
      { id: "s2", title: "Bad link", url: "javascript:alert(1)", kind: "web" },
    ],
    chapters: [
      {
        id: "ch-1",
        title: "Reading the code",
        status: "done",
        tags: ["auth"],
        blocks: [{ id: "md-1", type: "markdown", md: "The agent opened `/Users/alice/work/app/auth.ts` with token ghp_abcdefghijklmnopqrstuvwxyz0123456789 [e1]." }],
      },
      { id: "ch-2", title: "Not written yet", status: "pending", plan: "Title: Not written yet", tags: [], blocks: [] },
    ],
    notes: [{ id: "n-1", anchor: { chapterId: "ch-1", blockId: "md-1", quote: "opened" }, kind: "note", text: "remember this", tags: ["todo"], createdAt: AT }],
    threads: [{ id: "t-1", parentId: null, anchor: { chapterId: "ch-1" }, question: "Why?", action: "custom", status: "done", answer: [{ id: "a-1", type: "markdown", md: "Because." }], createdAt: AT }],
    tags: ["work"],
    kept: ["md-1"],
    versions: [{ id: "v-1", at: AT, label: "Simpler", chapterId: "ch-1", title: "Old", blocks: [] }],
    costUsd: 1.25,
    createdAt: AT,
    updatedAt: AT,
  });
}

function htmlFor(data: unknown): string {
  return `<!doctype html><html><head><title>x</title></head><body><script id="howbook-data" type="application/json">${exporter.scriptSafeJson(data)}</script></body></html>`;
}

describe("scrub", () => {
  it("replaces home folders with ~ and leaves URLs alone", () => {
    expect(share.scrub("open /Users/alice/work/a.ts", HOME)).toBe("open ~/work/a.ts");
    expect(share.scrub("file:///Users/bob/x and /home/carol/y and C:\\Users\\dan\\z", HOME)).toBe("file://~/x and ~/y and ~\\z");
    expect(share.scrub("see https://example.com/home/page", HOME)).toBe("see https://example.com/home/page");
  });

  it("takes out keys and tokens but keeps ordinary code", () => {
    const text = [
      "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "AKIAABCDEFGHIJKLMNOP",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
      "api_key = 'a1b2c3d4e5f6g7h8i9j0'",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const out = share.scrub(text, HOME);
    expect(out).not.toMatch(/abcdefghijklmnop|AKIAABCD|MIIE|a1b2c3d4/);
    expect(out).toContain("Bearer [redacted]");
    expect(out).toContain("api_key = '[redacted]'");
    expect(share.scrub("password: process.env.DB_PASSWORD; token: string", HOME)).toBe("password: process.env.DB_PASSWORD; token: string");
  });

  it("handles empty text", () => {
    expect(share.scrub("", HOME)).toBe("");
  });
});

describe("shareable", () => {
  it("leaves out everything personal by default", () => {
    const out = share.shareable(sampleBook(), share.PRIVATE, HOME);
    expect(out.notes).toEqual([]);
    expect(out.threads).toEqual([]);
    expect(out.tags).toEqual([]);
    expect(out.chapters.map((c) => c.tags)).toEqual([[]]);
    expect(out.chapters.map((c) => c.id)).toEqual(["ch-1"]);
    expect(out.versions).toEqual([]);
    expect(out.kept).toEqual([]);
    expect(out.material).toBeUndefined();
    expect(out.knows).toBe("");
    expect(out.costUsd).toBe(0);
    expect(out.session).toMatchObject({ file: "", cwd: "", filesWritten: ["~/work/app/auth.ts"] });
    expect(out.repo?.root).toBe("");
    expect(out.sources.find((s) => s.id === "e1")?.excerpt).toBeUndefined();
    expect(out.sources.find((s) => s.id === "s1")?.excerpt).toBe("public text");
    expect(out.sources.find((s) => s.id === "s2")?.url).toBeUndefined();
    const json = JSON.stringify(out);
    expect(json).not.toContain("/Users/alice");
    expect(json).not.toContain("ghp_");
    expect(json).not.toContain("sk-proj");
  });

  it("includes notes, tags, questions and excerpts only when asked, still scrubbed", () => {
    const out = share.shareable(sampleBook(), { notes: true, tags: true, threads: true, excerpts: true }, HOME);
    expect(out.notes).toHaveLength(1);
    expect(out.notes[0]!.tags).toEqual(["todo"]);
    expect(out.threads).toHaveLength(1);
    expect(out.tags).toEqual(["work"]);
    expect(out.chapters[0]!.tags).toEqual(["auth"]);
    expect(out.sources[0]!.excerpt).toBe("cat ~/work/app/.env\nOPENAI_API_KEY=[redacted]");
  });

  it("keeps a note that matched its block matching after scrubbing", async () => {
    const blocks = await import("../src/server/pipeline/blocks");
    const book = sampleBook();
    book.notes[0]!.blockHash = blocks.blockHash(book.chapters[0]!.blocks[0]!);
    const out = share.shareable(book, { ...share.PRIVATE, notes: true }, HOME);
    expect(out.notes[0]!.blockHash).toBe(blocks.blockHash(out.chapters[0]!.blocks[0]!));
  });

  it("does not change the book it was given", () => {
    const book = sampleBook();
    share.shareable(book, share.PRIVATE, HOME);
    expect(book.notes).toHaveLength(1);
    expect(book.session?.file).toContain("/Users/alice");
  });
});

describe("readShared and toLocalBook", () => {
  it("round-trips a shared HTML file into a new editable book", () => {
    const data = { ...share.sharedData(sampleBook(), { ...share.PRIVATE, notes: true }), book: share.shareable(sampleBook(), { ...share.PRIVATE, notes: true }, HOME) };
    const read = share.readShared(htmlFor(data));
    const book = share.toLocalBook(read, undefined, new Date(AT));
    expect(book.id).not.toBe("book-1");
    expect(book.status).toBe("ready");
    expect(book.title).toBe("How the login fix was built");
    expect(book.notes).toHaveLength(1);
    expect(book.imported).toEqual({ at: AT, link: undefined });
    expect(book.chapters[0]!.blocks[0]!.type).toBe("markdown");
  });

  it("never trusts local paths or script links from a shared file", () => {
    const evil = sampleBook();
    evil.chapters = evil.chapters.map((c) => ({ ...c, status: c.id === "ch-2" ? "writing" : c.status }));
    const book = share.toLocalBook(share.readShared(JSON.stringify({ kind: "book", book: evil })));
    expect(book.session?.file).toBe("");
    expect(book.session?.cwd).toBe("");
    expect(book.repo?.root).toBe("");
    expect(book.sources.find((s) => s.id === "s2")?.url).toBeUndefined();
    expect(book.chapters.map((c) => c.id)).toEqual(["ch-1"]);
    expect(book.published).toBeUndefined();
    expect(book.provider).toBe("");
  });

  it("turns a single shared diagram into a one-diagram book", () => {
    const scene = { id: "sc1", title: "Login", actors: [{ id: "a", label: "User", kind: "user" }, { id: "b", label: "API", kind: "server" }], steps: [{ id: "s1", from: "a", to: "b", label: "POST /login", narration: "The user signs in." }] };
    const flow = { id: "f1", schemaVersion: 1, origin: "ai", title: "Login", intro: "How it works.", status: "ready", scene, createdAt: AT, updatedAt: AT };
    const book = share.toLocalBook(share.readShared(htmlFor({ kind: "flow", flow })));
    expect(book.depth).toBe("quick");
    expect(book.chapters).toHaveLength(1);
    expect(book.chapters[0]!.kind).toBe("lead");
    expect(book.chapters[0]!.blocks.map((b) => b.type)).toEqual(["markdown", "scene"]);
  });

  it("explains what's wrong with files that aren't shares", () => {
    expect(() => share.readShared("<html><body>hello</body></html>")).toThrow(/isn't a shared HowBook/);
    expect(() => share.readShared("")).toThrow(/isn't a shared HowBook/);
    expect(() => share.readShared('<script id="howbook-data" type="application/json">{oops</script>')).toThrow(/damaged/);
    expect(() => share.readShared(JSON.stringify({ kind: "book", book: { title: "x" } }))).toThrow(/damaged/);
    expect(() => share.readShared(JSON.stringify({ kind: "book", book: sampleBook(), share: { format: share.SHARE_FORMAT + 1 } }))).toThrow(/newer HowBook/);
  });
});

describe("links", () => {
  it("recognizes share links and gist pages", () => {
    expect(share.isShareLink("https://evanl666.github.io/howbook/#gist=alice/0123456789abcdef")).toBe(true);
    expect(share.isShareLink("https://gist.github.com/alice/0123456789abcdef")).toBe(true);
    expect(share.isShareLink("https://example.com/article")).toBe(false);
    expect(share.dataUrl("https://evanl666.github.io/howbook/#gist=alice/0123456789abcdef")).toBe("https://gist.githubusercontent.com/alice/0123456789abcdef/raw/howbook.json");
    expect(() => share.dataUrl("not a link")).toThrow(share.ShareError);
  });

  it("opens #src= links to a book on the viewer's own site, and nothing that leaves it", () => {
    const page = "https://evanl666.github.io/howbook/#src=gallery/micrograd.json";
    expect(share.isShareLink(page)).toBe(true);
    expect(share.dataUrl(page)).toBe("https://evanl666.github.io/howbook/gallery/micrograd.json");
    expect(links.srcDataUrl("http://localhost:4173/#src=gallery/a_b-1.json")).toBe("http://localhost:4173/gallery/a_b-1.json");
    for (const bad of ["#src=../secret.json", "#src=gallery/../../x.json", "#src=//evil.com/x.json", "#src=/etc/x.json", "#src=https://evil.com/x.json", "#src=gallery/x.html", "#src=gallery/x.json?y"]) {
      expect(links.srcDataUrl(`https://evanl666.github.io/howbook/${bad}`), bad).toBeNull();
      expect(share.isShareLink(`https://evanl666.github.io/howbook/${bad}`), bad).toBe(false);
    }
    expect(links.srcDataUrl("file:///tmp/#src=gallery/x.json")).toBeNull();
  });

  it("links code refs to GitHub only for a repo that came from GitHub", () => {
    const ref = { file: "micrograd/engine.py", startLine: 13, endLine: 33 };
    expect(links.githubLines({ name: "karpathy/micrograd", head: "7bc720e" }, ref)).toBe("https://github.com/karpathy/micrograd/blob/7bc720e/micrograd/engine.py#L13-L33");
    expect(links.githubLines({ name: "karpathy/micrograd", head: "7bc720e" }, { ...ref, endLine: 13 })).toMatch(/#L13$/);
    expect(links.githubLines({ name: "app", head: "7bc720e" }, ref)).toBeNull();
    expect(links.githubLines({ name: "karpathy/micrograd" }, ref)).toBeNull();
    expect(links.githubLines(undefined, ref)).toBeNull();
  });

  it("downloads a link's gist and explains a link that was unpublished", async () => {
    const seen: string[] = [];
    vitest.vi.stubGlobal("fetch", async (url: string) => {
      seen.push(url);
      return url.includes("/gone") ? new Response("Not Found", { status: 404 }) : new Response(JSON.stringify({ kind: "book", book: sampleBook() }));
    });
    try {
      const data = await share.fetchShared("https://evanl666.github.io/howbook/#gist=alice/0123456789abcdef");
      expect(data.kind).toBe("book");
      expect(seen).toEqual(["https://gist.githubusercontent.com/alice/0123456789abcdef/raw/howbook.json"]);
      await expect(share.fetchShared("https://example.com/gone")).rejects.toThrow(/unpublished/);
    } finally {
      vitest.vi.unstubAllGlobals();
    }
  });

  it("reads only explicit trues as options", () => {
    expect(share.options({ notes: "1", tags: "true", threads: true, excerpts: "yes" })).toEqual({ notes: true, tags: true, threads: true, excerpts: false });
    expect(share.options(undefined)).toEqual(share.PRIVATE);
  });
});

describe("publish", () => {
  function fakeGh(replies: Record<string, string | Error>) {
    const calls: { args: string[]; input?: string }[] = [];
    const run: share.GhRunner = async (args, input) => {
      calls.push({ args, input });
      const key = args.slice(0, 4).join(" ");
      const hit = Object.entries(replies).find(([k]) => key.startsWith(k));
      if (!hit) throw new Error(`unexpected gh ${key}`);
      if (hit[1] instanceof Error) throw hit[1];
      return hit[1];
    };
    return { run, calls };
  }
  const reply = JSON.stringify({ id: "0123456789abcdef", html_url: "https://gist.github.com/alice/0123456789abcdef", owner: { login: "alice" } });

  it("creates a secret gist with the clean book and returns the viewer link", async () => {
    const gh = fakeGh({ "api gists": reply });
    const pub = await share.publish(sampleBook(), share.PRIVATE, gh.run, new Date(AT));
    expect(pub).toMatchObject({ gistId: "0123456789abcdef", owner: "alice", url: `${share.DEFAULT_VIEWER_URL}#gist=alice/0123456789abcdef`, at: AT, includes: share.PRIVATE });
    const body = JSON.parse(gh.calls[0]!.input!);
    expect(body.public).toBe(false);
    const sent = JSON.parse(body.files[share.GIST_FILE].content);
    expect(sent.book.notes).toEqual([]);
    expect(JSON.stringify(sent)).not.toContain("/Users/alice");
  });

  it("updates the same gist, and makes a new one when it was deleted on GitHub", async () => {
    const book = { ...sampleBook(), published: { gistId: "old0000000", owner: "alice", url: "u", gistUrl: "g", at: AT, includes: share.PRIVATE } };
    const update = fakeGh({ "api -X PATCH gists/old0000000": reply });
    await share.publish(book, share.PRIVATE, update.run);
    expect(update.calls).toHaveLength(1);
    expect(JSON.parse(update.calls[0]!.input!).public).toBeUndefined();

    const gone = fakeGh({ "api -X PATCH": new share.GhError("gh: Not Found (HTTP 404)"), "api gists": reply });
    expect((await share.publish(book, share.PRIVATE, gone.run)).gistId).toBe("0123456789abcdef");
    expect(gone.calls.map((c) => c.args[1])).toEqual(["-X", "gists"]);
  });

  it("says why when gh is missing or signed out", async () => {
    await expect(share.publish(sampleBook(), share.PRIVATE, fakeGh({ "api gists": new share.GhError("spawn gh ENOENT", true) }).run)).rejects.toThrow(/Install the GitHub CLI/);
    await expect(share.publish(sampleBook(), share.PRIVATE, fakeGh({ "api gists": new share.GhError("HTTP 401: Bad credentials") }).run)).rejects.toThrow(/gh auth login/);
    expect(await share.ghStatus(fakeGh({ "api user": new share.GhError("not logged in") }).run)).toEqual({ ok: false, why: "Sign in with `gh auth login` to make links." });
    expect(await share.ghStatus(fakeGh({ "api user": "alice\n" }).run)).toEqual({ ok: true, login: "alice" });
  });

  it("treats an already deleted gist as unpublished", async () => {
    await expect(share.unpublish("gone00000000", fakeGh({ "api -X DELETE": new share.GhError("HTTP 404: Not Found") }).run)).resolves.toBeUndefined();
    await expect(share.unpublish("x0000000", fakeGh({ "api -X DELETE": new share.GhError("HTTP 500") }).run)).rejects.toThrow(share.ShareError);
  });
});

describe("share routes", () => {
  it("imports a shared file, publishes through gh and unpublishes", async () => {
    process.env.HOWBOOK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-share-"));
    process.env.HOWBOOK_PROVIDER = "mock";
    const log = path.join(process.env.HOWBOOK_HOME, "gh.log");
    const gh = path.join(process.env.HOWBOOK_HOME, "gh");
    // A stand-in for the GitHub CLI: logs its arguments and answers like the gists API.
    fs.writeFileSync(gh, `#!/bin/sh\necho "$@" >> "${log}"\ncat > /dev/null\necho '{"id":"0123456789abcdef","html_url":"https://gist.github.com/alice/0123456789abcdef","owner":{"login":"alice"}}'\n`, { mode: 0o700 });
    process.env.HOWBOOK_GH = gh;
    const mod = await import("../src/server/app");
    const app = mod.createApp();
    const H = { host: "localhost:4477", "content-type": "application/json" };
    const call = async (method: string, route: string, body?: unknown) => {
      const res = await app.request(route, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, any> };
    };

    const imported = await call("POST", "/api/import", { html: htmlFor({ kind: "book", book: sampleBook() }) });
    expect(imported.status).toBe(200);
    const id = imported.data.book.id as string;
    expect(imported.data.book.repo.root).toBe("");
    expect((await call("GET", "/api/books")).data.books.map((b: any) => b.id)).toContain(id);
    // Its repository isn't on this computer, so no file can be read through it.
    expect((await call("GET", `/api/books/${id}/file?path=etc/passwd`)).status).toBe(400);
    expect((await call("POST", "/api/import", { html: "<html></html>" })).data.error).toMatch(/isn't a shared HowBook/);
    expect((await call("POST", "/api/import", {})).status).toBe(400);

    const published = await call("POST", `/api/books/${id}/publish`, { notes: true });
    expect(published.data.book.published).toMatchObject({ gistId: "0123456789abcdef", includes: { notes: true, tags: false } });
    const removed = await call("DELETE", `/api/books/${id}/publish`);
    expect(removed.data.book.published).toBeUndefined();
    expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual(["api gists --input -", "api -X DELETE gists/0123456789abcdef"]);
    delete process.env.HOWBOOK_GH;
  });
});

describe("gallery", () => {
  it("publishes a book like a private share link, with a card for the index", () => {
    const book = sampleBook();
    book.chapters.push({ ...book.chapters[0]!, id: "ch-2", status: "writing", blocks: [] });
    const { item, data } = gallery.entry(book, "login.json", new Date(AT));
    expect(item).toEqual({ file: "login.json", title: book.title, kind: "session", label: "Claude Code session", blurb: expect.any(String), chapters: 1, diagrams: 0 });
    expect(item.blurb).not.toMatch(/\[e1\]|`|\/Users\/alice/);
    expect(data.book.notes).toEqual([]);
    expect(data.book.tags).toEqual([]);
    expect(JSON.stringify(data)).not.toMatch(/\/Users\/alice|sk-proj-|ghp_/);
  });

  it("labels each kind of book and refuses one with nothing finished", () => {
    const book = sampleBook();
    expect(gallery.label({ ...book, mode: "repo", repo: { root: "", name: "karpathy/micrograd" } })).toBe("karpathy/micrograd");
    expect(gallery.label({ ...book, mode: "topic" })).toBe("Question");
    expect(gallery.label({ ...book, mode: "text", sources: [{ id: "s1", title: "x", url: "https://www.anthropic.com/research/x", kind: "web" }] })).toBe("anthropic.com");
    expect(gallery.label({ ...book, mode: "text", sources: [] })).toBe("Article");
    expect(() => gallery.entry({ ...book, chapters: [] }, "x.json")).toThrow(/no finished chapter/);
  });

  it("clips a blurb at a word, and leaves a short one alone", () => {
    expect(gallery.clip("short")).toBe("short");
    expect(gallery.clip("")).toBe("");
    const long = gallery.clip("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(gallery.BLURB_CHARS);
    expect(long).toMatch(/word…$/);
  });
});
