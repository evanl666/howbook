import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";
import * as schema from "../src/shared/schema";
import * as blocks from "../src/server/pipeline/blocks";
import * as history from "../src/server/pipeline/history";
import * as search from "../src/server/search";
import * as tagLib from "../src/shared/tags";
import * as prompts from "../src/server/pipeline/prompts";
import * as cli from "../src/server/providers/cli";
import * as webApi from "../web/src/lib/api";
import * as place from "../web/src/lib/place";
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
  return { id, anchor, kind, text, createdAt: AT, blockHash: hashOf ? blocks.blockHash(hashOf) : undefined, tags: [] };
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
    expect(b.versions.map((x) => x.label)).toEqual(["Made it simpler", "Undid: Made it simpler"]);
    expect(b.versions[1]!.undid).toBe(true);
    // The undo itself can be undone: a redo, labeled as one, without stacking prefixes.
    history.restore(b, b.versions[1]!.id);
    expect(b.chapters[0]!.blocks.map((x) => x.id)).toEqual(["m9"]);
    expect(b.versions[2]).toMatchObject({ label: "Redid: Made it simpler", undid: false });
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
    const big = makeBook({ chapters: [{ id: "c1", title: "x", status: "done", tags: [], blocks: Array.from({ length: 100 }, (_, i) => md(`m${i}`, "the word cache")) }] });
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

  it("lists the same sessions without holding the server, and none from empty homes", async () => {
    expect(await sessions.listSessionsAsync({ homes, minSteps: 1 })).toEqual(sessions.listSessions({ homes, minSteps: 1 }));
    const none = { claude: path.join(dir, "none-c"), codex: path.join(dir, "none-x"), copilot: path.join(dir, "none-p") };
    expect(await sessions.listSessionsAsync({ homes: none })).toEqual([]);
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

describe("tags", () => {
  it("normalizes a tag: no #, lower case, spaces as dashes, capped", () => {
    expect(tagLib.normalizeTag("  #Rust Async ")).toBe("rust-async");
    expect(tagLib.normalizeTag("x".repeat(80))).toHaveLength(tagLib.MAX_TAG_CHARS);
  });

  it("an empty or bare-# tag normalizes to ''", () => {
    expect(tagLib.normalizeTag("")).toBe("");
    expect(tagLib.normalizeTag(" ## ")).toBe("");
  });

  it("cleanTags drops blanks and repeats and keeps at most MAX_TAGS", () => {
    expect(tagLib.cleanTags([])).toEqual([]);
    expect(tagLib.cleanTags(["Go"])).toEqual(["go"]);
    expect(tagLib.cleanTags(["Go", "#go", " ", "db"])).toEqual(["go", "db"]);
    expect(tagLib.cleanTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(tagLib.MAX_TAGS);
  });

  it("old books without tags load with empty tag lists", () => {
    const b = makeBook();
    expect(b.tags).toEqual([]);
    expect(b.chapters[0]!.tags).toEqual([]);
  });
});

describe("search by tag", () => {
  const tagged = () => {
    const b = makeBook({ tags: ["infra"] });
    b.chapters[1]!.tags = ["eviction"];
    b.notes = [{ ...note("n1", { chapterId: "c1", blockId: "m1" }, "note", "check the hot keys"), tags: ["todo"] }];
    return b;
  };

  it("splits #tags from words", () => {
    expect(search.parseQuery("cache #Infra #infra  key")).toEqual({ words: ["cache", "key"], tags: ["infra"] });
    expect(search.parseQuery("")).toEqual({ words: [], tags: [] });
    expect(search.parseQuery("#")).toEqual({ words: ["#"], tags: [] });
  });

  it("tags alone list the tagged book, chapter and note", () => {
    const b = tagged();
    expect(search.search("#infra", [b]).map((h) => h.kind)).toEqual(["book"]);
    expect(search.search("#eviction", [b])).toMatchObject([{ kind: "chapter", chapterId: "c2", snippet: "Eviction", length: 0 }]);
    expect(search.search("#todo", [b])).toMatchObject([{ kind: "note", blockId: "m1" }]);
    expect(search.search("#nope", [b])).toEqual([]);
  });

  it("words plus a tag keep only matches under that tag, inherited from chapter and book", () => {
    const b = tagged();
    // "key" is in c1 (m1, the note) and c2 (m3); only c2 is tagged eviction.
    expect(search.search("key #eviction", [b]).map((h) => h.blockId)).toEqual(["m3"]);
    // The book tag covers every part of the book.
    expect(search.search("key #infra", [b]).length).toBe(search.search("key", [b]).length);
  });
});

describe("reader context and prompts", () => {
  it("readerContext lists the book's, chapters' and notes' tags", () => {
    const b = makeBook({ tags: ["infra"] });
    b.chapters[0]!.tags = ["basics"];
    b.notes = [{ ...note("n1", { chapterId: "c1", blockId: "m1" }, "note", "why?"), tags: ["exam"] }];
    const ctx = history.readerContext(b, "c1");
    expect(ctx).toContain("infra");
    expect(ctx).toContain("basics");
    expect(ctx).toContain("exam");
  });

  it("refine and revise prompts tell the model not to talk to the reader in the book", () => {
    expect(prompts.STANDALONE_RULE).toMatch(/reader/i);
    const common = { bookTitle: "Caches", chapterTitle: "Why cache", instruction: "", sources: "", reader: "NOTE: why?", level: "beginner" as const, knows: "", language: "English", repo: false };
    expect(prompts.refineBlockPrompt({ ...common, outline: "", target: "A cache.", action: "simpler" })).toContain(prompts.STANDALONE_RULE);
    expect(prompts.reviseChapterPrompt({ ...common, blocks: "[m1] markdown: A cache.", kept: [], instruction: "shorter" })).toContain(prompts.STANDALONE_RULE);
  });
});

describe("CLI failure lines", () => {
  const base: cli.RunResult = { stdout: "", stderr: "", code: 1 };
  it("names a timeout and a stop plainly", () => {
    expect(cli.failureDetail("Claude Code", { ...base, code: null, timedOut: true })).toMatch(/^Claude Code took longer than \d+ min and was stopped\./);
    expect(cli.failureDetail("Codex", { ...base, code: null, aborted: true })).toBe("Stopped.");
  });

  it("uses the last stderr line, else the exit code, never 'exit code null'", () => {
    expect(cli.failureDetail("Codex", { ...base, stderr: "warming up\nrate limited\n\n" })).toBe("Codex stopped without an answer: rate limited");
    expect(cli.failureDetail("Codex", base)).toBe("Codex stopped without an answer: exit code 1");
    expect(cli.failureDetail("Codex", { ...base, code: null })).not.toContain("null");
  });

  /** Longest a stopped call may take to end: the drain window plus slack for a slow machine. */
  const STOP_DEADLINE_MS = 4_000;

  it("Stop ends the call even when something the CLI started keeps its output open", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-cli-"));
    // Like Claude Code with a running tool: the CLI dies on SIGTERM, its child keeps stdout open.
    const script = path.join(dir, "cli.sh");
    fs.writeFileSync(script, "cat >/dev/null\necho started\nsleep 20\n");
    const controller = new AbortController();
    const started = Date.now();
    const done = cli.run("/bin/bash", [script], "prompt", dir, (line) => line === "started" && controller.abort(), controller.signal);
    const result = await done;
    expect(result.aborted).toBe(true);
    expect(cli.failureDetail("Claude Code", result)).toBe("Stopped.");
    expect(Date.now() - started).toBeLessThan(STOP_DEADLINE_MS);
  }, 30_000);
});

describe("selection bar placement", () => {
  const reader = { left: 232, right: 1100 };
  it("stays over the selection in the middle of the reader", () => {
    expect(place.barCenter(600, 480, reader, 8)).toBe(600);
  });
  it("never spills over the chapter list or the margin", () => {
    // The 480px bar over a word at the reader's left edge used to start under the chapter list.
    expect(place.barCenter(356, 480, reader, 8) - 240).toBe(240);
    expect(place.barCenter(1090, 480, reader, 8) + 240).toBe(1092);
  });
  it("centres on a reader narrower than the bar", () => {
    expect(place.barCenter(300, 480, { left: 100, right: 400 }, 8)).toBe(250);
  });
});

describe("live page updates", () => {
  it("newer keeps the later save, so a late reply cannot undo a newer one", () => {
    const old = { updatedAt: "2026-01-01T00:00:01.000Z", v: 1 };
    const fresh = { updatedAt: "2026-01-01T00:00:02.000Z", v: 2 };
    expect(webApi.newer(fresh, old)).toBe(fresh);
    expect(webApi.newer(old, fresh)).toBe(fresh);
    expect(webApi.newer(undefined, old)).toBe(old);
    expect(webApi.newer(old, { ...old, v: 3 }).v).toBe(3);
  });
});
