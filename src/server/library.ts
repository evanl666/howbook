/**
 * How the library is organized: folders nested into a tree, which folder each book or
 * flow sits in, and the trash that makes every delete undoable.
 *
 * It lives in `library.json` next to the books, so moving a book never rewrites the book
 * (its updatedAt, and with it the "newest first" order, stays put). A library without the
 * file is simply one with no folders, which is how older libraries migrate.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as z from "zod";
import * as store from "./store";

/** Days a deleted book stays restorable; long enough to notice a mistake, short enough not to hoard. */
export const TRASH_KEEP_DAYS = 30;
/** Longer names stop fitting the sidebar and are almost always a paste by mistake. */
export const MAX_FOLDER_NAME = 80;

const DAY_MS = 24 * 60 * 60 * 1000;
const FILE = "library.json";
const SAFE_ID = /^[a-z0-9-]{1,80}$/i;

export const Folder = z.object({
  id: z.string(),
  name: z.string(),
  parent: z.string().nullable().default(null),
  collapsed: z.boolean().default(false),
  createdAt: z.string(),
});
export type Folder = z.infer<typeof Folder>;

export const ItemKind = z.enum(["book", "flow"]);
export type ItemKind = z.infer<typeof ItemKind>;

const TrashEntry = z.object({
  id: z.string(),
  deletedAt: z.string(),
  /** What the toast says was deleted, e.g. the book's title. */
  label: z.string(),
  /** Folders removed by this delete, to put back. */
  folders: z.array(Folder).default([]),
  /** Books and flows whose files went to the trash. */
  items: z.array(z.object({ kind: ItemKind, id: z.string() })).default([]),
  /** Where the trashed items were, and where the folders and items that moved up came from. */
  placement: z.record(z.string(), z.string()).default({}),
  movedFolders: z.array(z.object({ id: z.string(), parent: z.string().nullable() })).default([]),
});
type TrashEntry = z.infer<typeof TrashEntry>;

const Library = z.object({
  version: z.literal(1).default(1),
  folders: z.array(Folder).default([]),
  /** Item id to folder id; an item with no entry is at the top level. */
  placement: z.record(z.string(), z.string()).default({}),
  trash: z.array(TrashEntry).default([]),
});
type Library = z.infer<typeof Library>;

/** What the web app needs to draw the tree. */
export interface View {
  folders: Folder[];
  placement: Record<string, string>;
}

/** A request the library refuses; `status` is the HTTP status that fits it. */
export class LibraryError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

function file(): string {
  return path.join(store.home(), FILE);
}

function trashDir(entryId: string): string {
  if (!SAFE_ID.test(entryId)) throw new LibraryError("No such deleted item.", 404);
  return path.join(store.home(), "trash", entryId);
}

/** The part of a collection the library uses: where a file is, and whether it is there. */
interface Shelf {
  path(id: string): string;
  get(id: string): { title?: string } | undefined;
}

function collection(kind: ItemKind): Shelf {
  return kind === "book" ? store.books : store.flows;
}

/** Loads the library. A missing file is an empty library; an unreadable one is set aside, never lost. */
function load(): Library {
  let text: string;
  try {
    text = fs.readFileSync(file(), "utf8");
  } catch {
    return Library.parse({});
  }
  try {
    return Library.parse(JSON.parse(text));
  } catch {
    fs.renameSync(file(), path.join(store.home(), `library.unreadable-${Date.now()}.json`));
    return Library.parse({});
  }
}

function save(lib: Library): void {
  fs.mkdirSync(store.home(), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(lib, null, 1));
  fs.renameSync(tmp, file());
}

/** Loads, changes and saves in one synchronous step, so two requests never interleave. */
function change<T>(fn: (lib: Library) => T): T {
  const lib = load();
  const out = fn(lib);
  save(lib);
  return out;
}

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(5).toString("hex")}`;
}

function cleanName(name: string): string {
  const n = name.replace(/\s+/g, " ").trim();
  if (!n) throw new LibraryError("A folder needs a name.");
  if (n.length > MAX_FOLDER_NAME) throw new LibraryError(`Keep folder names under ${MAX_FOLDER_NAME} characters.`);
  return n;
}

function needFolder(lib: Library, id: string): Folder {
  const f = lib.folders.find((x) => x.id === id);
  if (!f) throw new LibraryError("No such folder.", 404);
  return f;
}

/** The folder and every folder inside it, at any depth. */
function subtree(lib: Library, id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of lib.folders) {
      if (f.parent && out.has(f.parent) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

/** Folders and placements, without placements that point at a folder that is gone. */
export function view(): View {
  const lib = load();
  const ids = new Set(lib.folders.map((f) => f.id));
  const placement = Object.fromEntries(Object.entries(lib.placement).filter(([, folder]) => ids.has(folder)));
  return { folders: lib.folders, placement };
}

/**
 * Makes a folder, at the top level or inside `parent`.
 *
 * @throws LibraryError for an empty or overlong name (400) or an unknown parent (404).
 */
export function createFolder(name: string, parent: string | null = null): Folder {
  return change((lib) => {
    if (parent) needFolder(lib, parent);
    const folder: Folder = { id: newId("dir"), name: cleanName(name), parent, collapsed: false, createdAt: new Date().toISOString() };
    lib.folders.push(folder);
    return folder;
  });
}

/**
 * Renames, moves, collapses or expands a folder.
 *
 * @throws LibraryError for an unknown folder or parent (404), a bad name (400), or a move into itself (409).
 */
export function updateFolder(id: string, patch: { name?: string; parent?: string | null; collapsed?: boolean }): Folder {
  return change((lib) => {
    const folder = needFolder(lib, id);
    if (patch.name !== undefined) folder.name = cleanName(patch.name);
    if (patch.parent !== undefined) {
      if (patch.parent !== null) {
        needFolder(lib, patch.parent);
        if (subtree(lib, id).has(patch.parent)) throw new LibraryError("A folder can't go inside itself.", 409);
      }
      folder.parent = patch.parent;
    }
    if (patch.collapsed !== undefined) folder.collapsed = patch.collapsed;
    return folder;
  });
}

/**
 * Puts a book or flow into a folder, or at the top level when `folder` is null.
 *
 * @throws LibraryError when the item (404) or the folder (404) does not exist.
 */
export function move(kind: ItemKind, id: string, folder: string | null): void {
  if (!SAFE_ID.test(id) || !collection(kind).get(id)) throw new LibraryError(`No such ${kind}.`, 404);
  change((lib) => {
    if (folder) {
      needFolder(lib, folder);
      lib.placement[id] = folder;
    } else delete lib.placement[id];
  });
}

/** Moves an item's file into the trash entry's folder; false when there was no such file. */
function trashFile(entryId: string, kind: ItemKind, id: string): boolean {
  const from = collection(kind).path(id);
  if (!fs.existsSync(from)) return false;
  const dir = path.join(trashDir(entryId), `${kind}s`);
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(from, path.join(dir, `${id}.json`));
  return true;
}

/**
 * Deletes a book or flow: its file (with its notes, tags and history) goes to the trash,
 * restorable with {@link restore} for {@link TRASH_KEEP_DAYS} days.
 *
 * @returns The trash entry's id, for Undo.
 * @throws LibraryError when there is no such item (404).
 */
export function trashItem(kind: ItemKind, id: string): string {
  const doc = SAFE_ID.test(id) ? collection(kind).get(id) : undefined;
  if (!doc) throw new LibraryError(`No such ${kind}.`, 404);
  return change((lib) => {
    purgeOld(lib);
    const entry: TrashEntry = { id: newId("del"), deletedAt: new Date().toISOString(), label: doc.title ?? "", folders: [], items: [{ kind, id }], placement: {}, movedFolders: [] };
    if (lib.placement[id]) entry.placement[id] = lib.placement[id]!;
    delete lib.placement[id];
    trashFile(entry.id, kind, id);
    lib.trash.push(entry);
    return entry.id;
  });
}

/**
 * Deletes a folder. With `contents: "keep"` what is inside moves up to the folder's parent;
 * with `"delete"` the folders inside and every book and flow in them go to the trash too.
 * `stop` is called for each trashed item first, so generation on it ends.
 *
 * @returns The trash entry's id, for Undo, and how many books and flows were deleted.
 * @throws LibraryError when there is no such folder (404).
 */
export function deleteFolder(id: string, contents: "keep" | "delete", stop: (kind: ItemKind, id: string) => void = () => undefined): { trash: string; items: number } {
  return change((lib) => {
    purgeOld(lib);
    const folder = needFolder(lib, id);
    const entry: TrashEntry = { id: newId("del"), deletedAt: new Date().toISOString(), label: folder.name, folders: [], items: [], placement: {}, movedFolders: [] };
    const gone = contents === "delete" ? subtree(lib, id) : new Set([id]);
    entry.folders = lib.folders.filter((f) => gone.has(f.id));
    lib.folders = lib.folders.filter((f) => !gone.has(f.id));
    for (const f of lib.folders) {
      if (f.parent && gone.has(f.parent)) {
        entry.movedFolders.push({ id: f.id, parent: f.parent });
        f.parent = folder.parent;
      }
    }
    for (const [item, at] of Object.entries(lib.placement)) {
      if (!gone.has(at)) continue;
      entry.placement[item] = at;
      if (contents === "keep") {
        if (folder.parent) lib.placement[item] = folder.parent;
        else delete lib.placement[item];
        continue;
      }
      delete lib.placement[item];
      for (const kind of ItemKind.options) {
        if (!collection(kind).get(item)) continue;
        stop(kind, item);
        if (trashFile(entry.id, kind, item)) entry.items.push({ kind, id: item });
      }
    }
    lib.trash.push(entry);
    return { trash: entry.id, items: entry.items.length };
  });
}

/** A book or flow that was mid-generation when deleted can't pick up again; say so, as after a restart. */
function settle(kind: ItemKind, file: string): void {
  const doc = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, any>;
  let changed = false;
  if (kind === "flow" && doc.status === "working") {
    doc.status = doc.scene ? "ready" : "error";
    doc.error = "Stopped when it was deleted. Try again.";
    changed = true;
  }
  if (kind === "book") {
    if (doc.status === "researching" || doc.status === "writing") {
      doc.status = "error";
      doc.error = "Stopped when it was deleted. Retry to finish it.";
      for (const ch of doc.chapters ?? []) if (ch.status === "writing" || ch.status === "pending") ch.status = "error";
      changed = true;
    }
    for (const r of doc.revising ?? []) {
      if (!r.error) {
        r.error = "Stopped when it was deleted. Try again.";
        changed = true;
      }
    }
  }
  // Written as is, keeping updatedAt, so the book returns to its old place in the list.
  if (changed) fs.writeFileSync(file, JSON.stringify(doc, null, 1));
}

/**
 * Undoes a delete: puts the books, flows and folders back where they were. A folder whose
 * parent is gone since goes to the top level; a move that would now nest a folder in itself is skipped.
 *
 * @returns What came back.
 * @throws LibraryError when the delete is unknown or already purged (404).
 */
export function restore(entryId: string): { items: { kind: ItemKind; id: string }[]; folders: number } {
  return change((lib) => {
    const entry = lib.trash.find((t) => t.id === entryId);
    if (!entry) throw new LibraryError("This can no longer be undone.", 404);
    const items: { kind: ItemKind; id: string }[] = [];
    for (const it of entry.items) {
      const from = path.join(trashDir(entry.id), `${it.kind}s`, `${it.id}.json`);
      const to = collection(it.kind).path(it.id);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      settle(it.kind, from);
      fs.renameSync(from, to);
      items.push(it);
    }
    const back = new Set(entry.folders.map((f) => f.id));
    const known = () => new Set(lib.folders.map((f) => f.id));
    for (const f of entry.folders) if (!known().has(f.id)) lib.folders.push({ ...f });
    for (const f of lib.folders) if (back.has(f.id) && f.parent && !known().has(f.parent)) f.parent = null;
    for (const m of entry.movedFolders) {
      const f = lib.folders.find((x) => x.id === m.id);
      if (!f || (m.parent && (!known().has(m.parent) || subtree(lib, f.id).has(m.parent)))) continue;
      f.parent = m.parent;
    }
    const exists = known();
    for (const [item, at] of Object.entries(entry.placement)) {
      const present = ItemKind.options.some((k) => collection(k).get(item));
      if (present && exists.has(at)) lib.placement[item] = at;
    }
    lib.trash = lib.trash.filter((t) => t.id !== entry.id);
    fs.rmSync(trashDir(entry.id), { recursive: true, force: true });
    return { items, folders: entry.folders.length };
  });
}

function purgeOld(lib: Library, now = Date.now()): number {
  const cutoff = now - TRASH_KEEP_DAYS * DAY_MS;
  const old = lib.trash.filter((t) => Date.parse(t.deletedAt) < cutoff);
  for (const t of old) fs.rmSync(trashDir(t.id), { recursive: true, force: true });
  lib.trash = lib.trash.filter((t) => !old.includes(t));
  return old.length;
}

/**
 * Removes deletes older than {@link TRASH_KEEP_DAYS} days for good.
 *
 * @returns How many were removed; 0 for an empty trash.
 */
export function purge(now = Date.now()): number {
  return change((lib) => purgeOld(lib, now));
}
