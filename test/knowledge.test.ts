import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";
import * as schema from "../src/shared/schema";
import * as blocks from "../src/server/pipeline/blocks";
import * as history from "../src/server/pipeline/history";
import * as search from "../src/server/search";
import * as inputs from "../src/server/inputs";
import * as sessions from "../src/server/sessions";

const { describe, it, expect } = vitest;

const AT = "2026-01-01T00:00:00.000Z";

function md(id: string, text: string): schema.Block {
  return { id, type: "markdown", md: text };
}

function makeBook(over: Partial<schema.Book> = {}): schema.Book {
  return schema.Book.parse({
    id: "book-test",
    schemaVersion: 1,
    title: "Caches",
    mode: "topic",
    prompt: "caches",
    level: "beginner",
    provider: "mock",
    status: "ready",
    createdAt: AT,
    updatedAt: AT,
    chapters: [
      { id: "c1", title: "Why cache", status: "done", blocks: [md("m1", "A cache keeps **hot keys** close [s1]."), md("m2", "Misses go to the database.")] },
      { id: "c2", title: "Eviction", status: "done", blocks: [md("m3", "LRU evicts the least recently used key.")] },
    ],
    ...over,
  });
}

function note(id: string, anchor: schema.Anchor, kind: schema.NoteKind, text = "", hashOf?: schema.Block): schema.Note {
  return { id, anchor, kind, text, createdAt: AT, blockHash: hashOf ? blocks.blockHash(hashOf) : undefined };
}

describe("history", () => {
  it("normalize ignores citations, markdown marks, links and spacing", () => {
    expect(history.normalize("A cache keeps **hot  keys** close [s1].")).toBe(history.normalize("a cache keeps hot keys close."));
    expect(history.normalize("[the docs](https://x.y) say `so`")).toBe("the docs say so");
    expect(history.normalize("")).toBe("");
  });

  it("snapshot saves a chapter and restore brings it back, undoably", () => {
    const b = makeBook();
    const v = history.snapshot(b, "c1", "Made it simpler")!;
    b.chapters[0]!.blocks = [md("m9", "Totally new.")];
    history.restore(b, v.id);
    expect(b.chapters[0]!.blocks.map((x) => x.id)).toEqual(["m1", "m2"]);
    expect(b.versions.map((x) => x.label)).toEqual(["Made it simpler", "Before going back to: Made it simpler"]);
    // The undo itself can be undone.
    history.restore(b, b.versions[1]!.id);
    expect(b.chapters[0]!.blocks.map((x) => x.id)).toEqual(["m9"]);
  });

  it("snapshot of a missing chapter does nothing; restore of a missing version throws", () => {
    const b = makeBook();
    expect(history.snapshot(b, "nope", "x")).toBeUndefined();
    expect(b.versions).toEqual([]);
    expect(() => history.restore(b, "v-missing")).toThrow(/no longer kept/);
  });

  it("keeps at most MAX_VERSIONS versions, dropping the oldest", () => {
    const b = makeBook();
    for (let i = 0; i < history.MAX_VERSIONS + 3; i++) history.snapshot(b, "c1", `change ${i}`);
    expect(b.versions).toHaveLength(history.MAX_VERSIONS);
    expect(b.versions[0]!.label).toBe("change 3");
  });

  it("refuses to restore a chapter that is being changed", () => {
    const b = makeBook();
    const v = history.snapshot(b, "c1", "x")!;
    b.revising.push({ chapterId: "c1", blockId: "m1", label: "Simpler", at: AT });
    expect(() => history.restore(b, v.id)).toThrow(/being changed/);
  });

  it("reanchor moves a note to the block that still has its words and keeps it current", () => {
    const b = makeBook();
    const old = b.chapters[0]!.blocks[1]!;
    b.notes.push(note("n1", { chapterId: "c1", blockId: "m2", quote: "go to the database" }, "note", "why?", old));
    b.chapters[0]!.blocks = [b.chapters[0]!.blocks[0]!, md("m7", "On a miss, reads go to the database and fill the cache.")];
    history.reanchor(b, b.chapters[0]!, new Set(["m2"]), "m7");
    expect(b.notes[0]!.anchor.blockId).toBe("m7");
    expect(b.notes[0]!.blockHash).toBe(blocks.blockHash(b.chapters[0]!.blocks[1]!));
  });

  it("reanchor flags a note whose words are gone and moves it to the fallback", () => {
    const b = makeBook();
    b.notes.push(note("n1", { chapterId: "c1", blockId: "m2", quote: "Misses go" }, "note", "", b.chapters[0]!.blocks[1]));
    b.notes.push(note("n2", { chapterId: "c1", blockId: "m2" }, "later"));
    b.kept = ["m2", "m3"];
    const oldHash = b.notes[0]!.blockHash;
    b.chapters[0]!.blocks = [md("m8", "Something else entirely.")];
    history.reanchor(b, b.chapters[0]!, new Set(["m1", "m2"]), "m8");
    expect(b.notes[0]!.anchor.blockId).toBe("m8");
    expect(b.notes[0]!.blockHash).toBe(oldHash);
    expect(b.notes[1]!.blockHash).toBe("changed");
    expect(b.kept).toEqual(["m3"]);
  });

  it("reanchor with no removed blocks changes nothing", () => {
    const b = makeBook();
    b.notes.push(note("n1", { chapterId: "c1", blockId: "m1" }, "note"));
    const before = structuredClone(b);
    history.reanchor(b, b.chapters[0]!, new Set(), "m1");
    expect(b).toEqual(before);
  });

  it("readerContext lists notes, marks, kept parts and questions; empty book gives ''", () => {
    expect(history.readerContext(makeBook())).toBe("");
    const b = makeBook({ kept: ["m3"] });
    b.notes.push(note("n1", { chapterId: "c1", blockId: "m1", quote: "hot keys" }, "note", "what counts as hot?"));
    b.notes.push(note("n2", { chapterId: "c2", blockId: "m3", quote: "least recently" }, "later"));
    b.threads.push({ id: "t1", anchor: { chapterId: "c1" }, question: "Is Redis a cache?", status: "done", answer: [], followUps: [], createdAt: AT } as unknown as schema.Thread);
    const ctx = history.readerContext(b, "c2");
    expect(ctx.indexOf("Marked to come back to")).toBeLessThan(ctx.indexOf("what counts as hot?"));
    expect(ctx).toContain('Note on "hot keys": what counts as hot?');
    expect(ctx).toContain("Marked as good, keep it: LRU evicts");
    expect(ctx).toContain("- Is Redis a cache?");
  });

  it("readerContext stays under READER_CONTEXT_CHARS", () => {
    const b = makeBook();
    for (let i = 0; i < 200; i++) b.notes.push(note(`n${i}`, { chapterId: "c1", blockId: "m1" }, "note", "x".repeat(150)));
    expect(history.readerContext(b).length).toBeLessThanOrEqual(history.READER_CONTEXT_CHARS);
  });
});

describe("search", () => {
  const b = makeBook();
  b.notes.push(note("n1", { chapterId: "c2", blockId: "m3", quote: "least recently used" }, "note", "compare with LFU"));

  it("finds titles, block text and notes, with where they are", () => {
    expect(search.search("caches", [b])[0]).toMatchObject({ bookId: "book-test", kind: "book" });
    const text = search.search("database", [b]);
    expect(text).toHaveLength(1);
    expect(text[0]).toMatchObject({ kind: "text", chapterId: "c1", blockId: "m2" });
    expect(search.search("LFU", [b])[0]).toMatchObject({ kind: "note", blockId: "m3" });
  });

  it("is case-insensitive and returns nothing for an empty or unmatched query", () => {
    expect(search.search("HOT KEYS", [b])).toHaveLength(1);
    expect(search.search("", [b])).toEqual([]);
    expect(search.search("   ", [b])).toEqual([]);
    expect(search.search("zebra", [b])).toEqual([]);
    expect(search.search("cache", [])).toEqual([]);
  });

  it("stops at SEARCH_LIMIT hits", () => {
    const big = makeBook({ chapters: [{ id: "c1", title: "x", status: "done", blocks: Array.from({ length: 100 }, (_, i) => md(`m${i}`, "the word cache")) }] });
    expect(search.search("word cache", [big])).toHaveLength(search.SEARCH_LIMIT);
  });
});

describe("inputs", () => {
  it("turns an article page into its title and readable text", () => {
    const page = `<html><head><title>How DNS works</title><style>p{}</style></head><body><nav>Menu</nav><article><h1>DNS</h1><p>A resolver asks &amp; caches.</p><script>x()</script></article></body></html>`;
    const r = inputs.htmlToText(page);
    expect(r.title).toBe("How DNS works");
    expect(r.text).toContain("A resolver asks & caches.");
    expect(r.text).not.toContain("x()");
    expect(r.text).not.toContain("p{}");
  });

  it("handles an empty page", () => {
    expect(inputs.htmlToText("").text).toBe("");
  });

  it("recognizes GitHub repository links and nothing else", () => {
    expect(inputs.githubRepo("https://github.com/sindresorhus/p-limit")).toMatchObject({ owner: "sindresorhus", name: "p-limit" });
    expect(inputs.githubRepo("github.com/karpathy/nanoGPT.git")).toMatchObject({ owner: "karpathy", name: "nanoGPT" });
    expect(inputs.githubRepo("https://github.com/a/b/tree/dev")).toMatchObject({ owner: "a", name: "b", branch: "dev" });
    expect(inputs.githubRepo("https://example.com/a/b")).toBeUndefined();
    expect(inputs.githubRepo("/Users/me/code")).toBeUndefined();
    expect(inputs.githubRepo("")).toBeUndefined();
  });
});

describe("sessions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-sessions-"));
  const homes: sessions.Homes = { claude: path.join(dir, "claude"), codex: path.join(dir, "codex"), copilot: path.join(dir, "copilot") };

  function write(file: string, lines: unknown[]): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n"));
    return file;
  }

  it("reads a Claude Code session: the ask, tool calls, their results and failures", () => {
    const file = write(path.join(homes.claude, "-tmp-app", "a1.jsonl"), [
      { type: "user", cwd: "/tmp/app", timestamp: AT, message: { role: "user", content: "Add a rate limiter" } },
      { type: "assistant", timestamp: AT, message: { role: "assistant", content: [{ type: "text", text: "I'll add a token bucket." }, { type: "tool_use", id: "t1", name: "Write", input: { file_path: "/tmp/app/limit.py", content: "x" } }] } },
      { type: "user", timestamp: AT, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
      { type: "assistant", timestamp: AT, message: { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "pytest" } }] } },
      { type: "user", timestamp: AT, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "1 failed", is_error: true }] } },
    ]);
    expect(sessions.agentOf(file, homes)).toBe("claude");
    const s = sessions.parseSession("claude", file);
    expect(s.stepsList[0]).toMatchObject({ n: 1, kind: "user", text: "Add a rate limiter" });
    expect(s.stepsList.map((x) => x.kind)).toEqual(["user", "agent", "tool", "tool"]);
    expect(s.stepsList[3]).toMatchObject({ failed: true });
    expect(s.filesWritten).toEqual(["limit.py"]);
    expect(sessions.renderTranscript(s.stepsList)).toContain("[e1] USER");
  });

  it("an empty session file has no steps", () => {
    const file = write(path.join(homes.claude, "-tmp-empty", "b.jsonl"), []);
    expect(sessions.parseSession("claude", file).stepsList).toEqual([]);
  });

  it("finds files written by apply_patch and heredocs", () => {
    expect(sessions.patchFiles("*** Begin Patch\n*** Add File: src/a.ts\n+x\n*** Update File: b.py\n*** End Patch")).toEqual(["src/a.ts", "b.py"]);
    expect(sessions.heredocFiles("cat > notes.md <<'EOF'\nhi\nEOF")).toEqual(["notes.md"]);
    expect(sessions.patchFiles("")).toEqual([]);
  });

  it("titles a session from its first ask", () => {
    expect(sessions.titleFrom("  fix the login bug\nand more")).toBe("fix the login bug");
    expect(sessions.isNoise("<command-name>/clear</command-name>")).toBe(true);
    expect(sessions.isNoise("Build a URL shortener")).toBe(false);
  });
});
