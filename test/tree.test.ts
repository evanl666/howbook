import * as vitest from "vitest";
import * as tree from "../src/shared/tree";

const F = (id: string, name: string, parent: string | null = null) => ({ id, name, parent });
const work = F("w", "Work");
const infra = F("i", "Infra", "w");
const deep = F("d", "Deep", "i");
const home = F("h", "home");
const all = [deep, work, infra, home];

vitest.describe("childFolders", () => {
  vitest.it("lists the folders directly inside a parent, by name", () => {
    vitest.expect(tree.childFolders(all, null).map((f) => f.name)).toEqual(["home", "Work"]);
    vitest.expect(tree.childFolders(all, "w")).toEqual([infra]);
  });
  vitest.it("gives nothing for an empty library or a leaf", () => {
    vitest.expect(tree.childFolders([], null)).toEqual([]);
    vitest.expect(tree.childFolders(all, "d")).toEqual([]);
  });
  vitest.it("shows a folder whose parent is gone at the top level", () => {
    vitest.expect(tree.childFolders([F("x", "Orphan", "gone")], null).map((f) => f.id)).toEqual(["x"]);
  });
});

vitest.describe("pathTo and folderOf", () => {
  vitest.it("walks from the top down", () => {
    vitest.expect(tree.pathTo(all, "d").map((f) => f.name)).toEqual(["Work", "Infra", "Deep"]);
    vitest.expect(tree.pathTo(all, "w")).toEqual([work]);
    vitest.expect(tree.pathTo(all, null)).toEqual([]);
    vitest.expect(tree.pathTo([], "w")).toEqual([]);
  });
  vitest.it("stops on a cycle instead of looping", () => {
    vitest.expect(tree.pathTo([F("a", "A", "b"), F("b", "B", "a")], "a").map((f) => f.id)).toEqual(["b", "a"]);
  });
  vitest.it("puts an item whose folder is gone at the top level", () => {
    vitest.expect(tree.folderOf(all, { book1: "d" }, "book1")).toBe("d");
    vitest.expect(tree.folderOf(all, { book1: "gone" }, "book1")).toBeNull();
    vitest.expect(tree.folderOf(all, {}, "book1")).toBeNull();
  });
});

vitest.describe("counts and subtree", () => {
  vitest.it("counts items in a folder and every folder above it", () => {
    const c = tree.counts(all, { b1: "d", b2: "w", b3: "gone" }, ["b1", "b2", "b3", "b4"]);
    vitest.expect(Object.fromEntries(c)).toEqual({ w: 2, i: 1, d: 1 });
  });
  vitest.it("counts nothing for no items, and one for a single item", () => {
    vitest.expect(tree.counts(all, {}, []).size).toBe(0);
    vitest.expect(Object.fromEntries(tree.counts([home], { b: "h" }, ["b"]))).toEqual({ h: 1 });
  });
  vitest.it("collects a folder with everything inside it", () => {
    vitest.expect([...tree.subtree(all, "w")].sort()).toEqual(["d", "i", "w"]);
    vitest.expect([...tree.subtree(all, "h")]).toEqual(["h"]);
    vitest.expect([...tree.subtree([], "x")]).toEqual(["x"]);
  });
});
