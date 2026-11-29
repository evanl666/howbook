import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";
import * as library from "../src/server/library";
import * as store from "../src/server/store";
import * as schema from "../src/shared/schema";

const { describe, it, expect, beforeEach } = vitest;

const DAY_MS = 24 * 60 * 60 * 1000;

function book(id: string, extra: Partial<schema.Book> = {}): schema.Book {
  const now = "2026-01-02T03:04:05.000Z";
  return schema.Book.parse({
    id,
    schemaVersion: 1,
    title: `Book ${id}`,
    subtitle: "",
    mode: "topic",
    prompt: "p",
    provider: "mock",
    level: "beginner",
    status: "ready",
    chapters: [],
    sources: [],
    notes: [{ id: "n1", anchor: { chapterId: "c", blockId: "b" }, kind: "note", text: "mine", createdAt: now, tags: ["kept"] }],
    threads: [],
    tags: ["infra"],
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
}

/** Writes a book without stamping updatedAt, like one saved long ago. */
function put(b: schema.Book): void {
  fs.mkdirSync(path.dirname(store.books.path(b.id)), { recursive: true });
  fs.writeFileSync(store.books.path(b.id), JSON.stringify(b));
}

beforeEach(() => {
  process.env.HOWBOOK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-lib-"));
});

describe("library folders", () => {
  it("reads a library with no library.json as one with no folders (older libraries)", () => {
    put(book("book-a"));
    expect(library.view()).toEqual({ folders: [], placement: {} });
  });

  it("nests folders, moves books, and keeps it all across a reload from disk", () => {
    put(book("book-a"));
    const work = library.createFolder("  Work  ");
    const infra = library.createFolder("Infra", work.id);
    library.move("book", "book-a", infra.id);
    library.updateFolder(work.id, { name: "Job", collapsed: true });
    const saved = JSON.parse(fs.readFileSync(path.join(store.home(), "library.json"), "utf8"));
    expect(saved.folders.map((f: library.Folder) => [f.name, f.parent, f.collapsed])).toEqual([
      ["Job", null, true],
      ["Infra", work.id, false],
    ]);
    expect(library.view().placement).toEqual({ "book-a": infra.id });
    expect(store.books.get("book-a")!.updatedAt).toBe("2026-01-02T03:04:05.000Z");
    library.move("book", "book-a", null);
    expect(library.view().placement).toEqual({});
  });

  it("refuses an empty name, an unknown parent, a missing book and a folder inside itself", () => {
    const a = library.createFolder("A");
    const b = library.createFolder("B", a.id);
    expect(() => library.createFolder("   ")).toThrow("A folder needs a name.");
    expect(() => library.createFolder("x".repeat(library.MAX_FOLDER_NAME + 1))).toThrow(/under/);
    expect(() => library.createFolder("C", "dir-nope")).toThrow("No such folder.");
    expect(() => library.move("book", "book-nope", a.id)).toThrow("No such book.");
    expect(() => library.move("book", "../etc", null)).toThrow("No such book.");
    expect(() => library.updateFolder(a.id, { parent: b.id })).toThrow("A folder can't go inside itself.");
    expect(() => library.updateFolder(a.id, { parent: a.id })).toThrow("A folder can't go inside itself.");
    library.updateFolder(b.id, { parent: null });
    expect(library.view().folders.find((f) => f.id === b.id)!.parent).toBeNull();
  });

  it("sets an unreadable library.json aside instead of losing or crashing on it", () => {
    fs.mkdirSync(store.home(), { recursive: true });
    fs.writeFileSync(path.join(store.home(), "library.json"), "{not json");
    expect(library.view().folders).toEqual([]);
    library.createFolder("Fresh");
    expect(fs.readdirSync(store.home()).some((f) => f.startsWith("library.unreadable-"))).toBe(true);
  });
});

describe("undoable deletes", () => {
  it("trashes a book with its notes and tags, hides it, and restores it in place", () => {
    put(book("book-a"));
    put(book("book-b"));
    const f = library.createFolder("F");
    library.move("book", "book-a", f.id);
    const trash = library.trashItem("book", "book-a");
    expect(store.books.get("book-a")).toBeUndefined();
    expect(store.list().map((b) => b.id)).toEqual(["book-b"]);
    expect(library.view().placement).toEqual({});

    expect(library.restore(trash).items).toEqual([{ kind: "book", id: "book-a" }]);
    const back = store.books.get("book-a")!;
    expect(back.notes[0]!.text).toBe("mine");
    expect(back.tags).toEqual(["infra"]);
    expect(back.updatedAt).toBe("2026-01-02T03:04:05.000Z");
    expect(library.view().placement).toEqual({ "book-a": f.id });
    expect(() => library.restore(trash)).toThrow("This can no longer be undone.");
  });

  it("marks a book that was being written as stopped when it comes back", () => {
    put(book("book-w", { status: "writing", chapters: [{ id: "c1", title: "One", status: "writing", blocks: [], tags: [] }] }));
    library.restore(library.trashItem("book", "book-w"));
    const back = store.books.get("book-w")!;
    expect(back.status).toBe("error");
    expect(back.chapters[0]!.status).toBe("error");
    expect(back.error).toMatch(/deleted/);
  });

  it("deletes a folder but keeps what was in it, moving it up one level, and undoes that", () => {
    put(book("book-a"));
    put(book("book-b"));
    const top = library.createFolder("Top");
    const mid = library.createFolder("Mid", top.id);
    const low = library.createFolder("Low", mid.id);
    library.move("book", "book-a", mid.id);
    library.move("book", "book-b", low.id);
    const { trash, items } = library.deleteFolder(mid.id, "keep");
    expect(items).toBe(0);
    let v = library.view();
    expect(v.folders.map((f) => [f.name, f.parent])).toEqual([
      ["Top", null],
      ["Low", top.id],
    ]);
    expect(v.placement).toEqual({ "book-a": top.id, "book-b": low.id });
    expect(store.books.get("book-a")).toBeDefined();

    library.restore(trash);
    v = library.view();
    expect(v.folders.find((f) => f.id === low.id)!.parent).toBe(mid.id);
    expect(v.placement).toEqual({ "book-a": mid.id, "book-b": low.id });
  });

  it("deletes a folder with everything in it, stopping its books, and undoes that", () => {
    put(book("book-a"));
    put(book("book-b"));
    put(book("book-c"));
    const top = library.createFolder("Top");
    const low = library.createFolder("Low", top.id);
    library.move("book", "book-a", top.id);
    library.move("book", "book-b", low.id);
    const stopped: string[] = [];
    const { trash, items } = library.deleteFolder(top.id, "delete", (_kind, id) => void stopped.push(id));
    expect(items).toBe(2);
    expect(stopped.sort()).toEqual(["book-a", "book-b"]);
    expect(library.view()).toEqual({ folders: [], placement: {} });
    expect(store.list().map((b) => b.id)).toEqual(["book-c"]);

    library.restore(trash);
    expect(library.view().folders.map((f) => f.name)).toEqual(["Top", "Low"]);
    expect(library.view().placement).toEqual({ "book-a": top.id, "book-b": low.id });
    expect(store.list()).toHaveLength(3);
  });

  it("puts a restored folder at the top level when its parent was deleted since", () => {
    const top = library.createFolder("Top");
    const low = library.createFolder("Low", top.id);
    const first = library.deleteFolder(low.id, "keep").trash;
    library.deleteFolder(top.id, "keep");
    library.restore(first);
    expect(library.view().folders).toMatchObject([{ id: low.id, parent: null }]);
  });

  it("purges deletes older than the keep window and keeps newer ones", () => {
    put(book("book-a"));
    put(book("book-b"));
    library.trashItem("book", "book-a");
    expect(library.purge(Date.now() + 1)).toBe(0);
    library.trashItem("book", "book-b");
    expect(library.purge(Date.now() + (library.TRASH_KEEP_DAYS + 1) * DAY_MS)).toBe(2);
    expect(fs.readdirSync(path.join(store.home(), "trash"))).toEqual([]);
  });

  it("purges nothing from an empty trash", () => {
    expect(library.purge()).toBe(0);
  });
});
