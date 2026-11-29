/**
 * The library: books and flows in a tree of folders, with search and tag filters,
 * drag-and-drop, a "Move to…" dialog, and deletes that can be undone.
 */
import * as React from "react";
import * as tree from "../../../src/shared/tree";
import * as api from "../lib/api";
import * as router from "../lib/router";
import * as toastLib from "../lib/toast";
import { Icon } from "./Icon";

export interface Folder {
  id: string;
  name: string;
  parent: string | null;
  collapsed: boolean;
  createdAt: string;
}

export interface LibView {
  folders: Folder[];
  placement: Record<string, string>;
}

export type ItemKind = "book" | "flow";

/** Something in the library that can be moved or deleted. */
export interface Target {
  kind: ItemKind | "folder";
  id: string;
  title: string;
}

interface BookRow {
  id: string;
  title: string;
  status: string;
  chapterCount: number;
  updatedAt: string;
  /** The book's own tags, and the tags on its chapters and notes. */
  tags: string[];
  innerTags: string[];
}

interface Item {
  kind: ItemKind;
  id: string;
  title: string;
  status: string;
  at: string;
  href: string;
  tags: string[];
}

interface Hit {
  bookId: string;
  bookTitle: string;
  chapterId?: string;
  blockId?: string;
  kind: "book" | "chapter" | "text" | "note" | "question";
  snippet: string;
  /** Where the matched word is in `snippet`; length 0 for a match by tag only. */
  at: number;
  length: number;
}

const EMPTY: LibView = { folders: [], placement: {} };
/** Tags listed under the search box, the most used first; more than this stops being a quick filter. */
const SIDEBAR_TAGS = 16;
/** Wait after the last keystroke before searching, so typing stays smooth. */
const SEARCH_DEBOUNCE_MS = 180;
/** How often lists refresh while something is still being made, so its dot turns green on its own. */
const WORKING_REFRESH_MS = 4000;
/** Indent per tree level: enough to read the nesting, little enough that deep trees still fit 252px. */
const INDENT_PX = 14;
/** A name for a folder the reader is about to rename. */
const NEW_FOLDER = "New folder";
const HIT_ICON: Record<Hit["kind"], string> = { book: "book", chapter: "list", text: "file", note: "sticky", question: "message" };
const DRAG_TYPE = "application/x-howbook";

function statusDot(status: string): string {
  if (status === "ready") return "done";
  if (status === "error") return "failed";
  return "working";
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The folder tree, as the server has it; refetched whenever the library changes. */
export function useLibView(deps: unknown[] = []): LibView {
  const version = api.useLibraryVersion();
  return api.useFetch<LibView>("/api/library", [version, ...deps]).data ?? EMPTY;
}

/** Where an item sits, as folder names from the top ("Work", "Infra"); `[]` at the top level. */
export function useFolderPath(id: string): string[] {
  const lib = useLibView();
  return tree.pathTo(lib.folders, tree.folderOf(lib.folders, lib.placement, id)).map((f) => f.name);
}

// ---------------------------------------------------------------------------
// Actions shared by the tree and the book and flow pages

interface Actions {
  /** Asks, then deletes a book or flow with an Undo toast. */
  remove: (t: Target & { kind: ItemKind }) => void;
  /** Asks (when it holds anything), then deletes a folder with an Undo toast. */
  removeFolder: (f: Folder) => void;
  /** Opens the "Move to…" dialog. */
  moveTo: (t: Target) => void;
  /** Moves without asking (drag-and-drop); `folder` null is the top level. */
  place: (t: Target, folder: string | null) => Promise<void>;
}

const ActionsContext = React.createContext<Actions | null>(null);

export function useLibraryActions(): Actions {
  const a = React.useContext(ActionsContext);
  if (!a) throw new Error("useLibraryActions needs a LibraryActions provider");
  return a;
}

type Dialog =
  | { kind: "delete"; target: Target & { kind: ItemKind } }
  | { kind: "deleteFolder"; folder: Folder; items: number }
  | { kind: "move"; target: Target; lib: LibView };

/** Holds the delete and move dialogs for the whole app. */
export function LibraryActions({ children }: { children: React.ReactNode }) {
  const toast = toastLib.useToast();
  const [dialog, setDialog] = React.useState<Dialog | null>(null);
  const close = () => setDialog(null);

  const undoable = (text: string, trash: string, after?: () => void) => {
    api.libraryChanged();
    toast(text, {
      label: "Undo",
      run: () =>
        void api
          .post(`/api/trash/${trash}/restore`)
          .then(() => (api.libraryChanged(), after?.()))
          .catch((e: Error) => toast(e.message)),
    });
  };

  const deleteItem = async (t: Target & { kind: ItemKind }) => {
    close();
    const href = `/${t.kind}/${t.id}`;
    const wasOpen = location.pathname === href;
    try {
      const { trash } = await api.del<{ trash: string }>(`/api/${t.kind}s/${t.id}`);
      if (wasOpen) router.navigate("/");
      undoable(`Deleted “${t.title}”`, trash, () => wasOpen && router.navigate(href));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const deleteFolder = async (f: Folder, contents: "keep" | "delete") => {
    close();
    try {
      const { trash } = await api.del<{ trash: string }>(`/api/folders/${f.id}?contents=${contents}`);
      undoable(`Deleted folder “${f.name}”`, trash);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const place = async (t: Target, folder: string | null) => {
    try {
      if (t.kind === "folder") await api.patch(`/api/folders/${t.id}`, { parent: folder });
      else await api.post("/api/library/move", { kind: t.kind, id: t.id, folder });
      api.libraryChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const actions: Actions = {
    remove: (target) => setDialog({ kind: "delete", target }),
    removeFolder: (folder) =>
      void api.get<LibView>("/api/library").then(async (lib) => {
        const inside = tree.subtree(lib.folders, folder.id);
        const [books, flows] = await Promise.all([api.get<{ books: { id: string }[] }>("/api/books"), api.get<{ flows: { id: string }[] }>("/api/flows")]);
        const items = [...books.books, ...flows.flows].filter((x) => inside.has(tree.folderOf(lib.folders, lib.placement, x.id) ?? "")).length;
        // An empty folder goes at once (with its empty subfolders); Undo is enough of a safety net.
        if (items === 0) void deleteFolder(folder, "delete");
        else setDialog({ kind: "deleteFolder", folder, items });
      }),
    moveTo: (target) => void api.get<LibView>("/api/library").then((lib) => setDialog({ kind: "move", target, lib })),
    place,
  };

  return (
    <ActionsContext.Provider value={actions}>
      {children}
      {dialog?.kind === "delete" && (
        <Confirm title={`Delete “${dialog.target.title}”?`} onClose={close}>
          <p>{dialog.target.kind === "book" ? "Its notes, tags and history go with it." : "The diagram and its narration go with it."} You can undo this.</p>
          <div className="confirm-actions">
            <button className="secondary" onClick={close}>
              Cancel
            </button>
            <button className="danger-fill" onClick={() => void deleteItem(dialog.target)} autoFocus>
              Delete
            </button>
          </div>
        </Confirm>
      )}
      {dialog?.kind === "deleteFolder" && (
        <Confirm title={`Delete folder “${dialog.folder.name}”?`} onClose={close}>
          <p>It holds {plural(dialog.items, "book")}. Keep them, and they move up one level.</p>
          <div className="confirm-actions">
            <button className="secondary" onClick={close}>
              Cancel
            </button>
            <button className="danger" onClick={() => void deleteFolder(dialog.folder, "delete")}>
              Delete them too
            </button>
            <button onClick={() => void deleteFolder(dialog.folder, "keep")} autoFocus>
              Keep the books
            </button>
          </div>
        </Confirm>
      )}
      {dialog?.kind === "move" && <MoveDialog target={dialog.target} lib={dialog.lib} onClose={close} onPick={(folder) => (close(), void place(dialog.target, folder))} />}
    </ActionsContext.Provider>
  );
}

function Confirm({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="confirm" role="alertdialog" aria-modal="true" aria-label={title}>
        <b>{title}</b>
        {children}
      </div>
    </div>
  );
}

/** Picks a folder with the mouse or the arrow keys; can make a new one on the way. */
function MoveDialog({ target, lib, onPick, onClose }: { target: Target; lib: LibView; onPick: (folder: string | null) => void; onClose: () => void }) {
  const toast = toastLib.useToast();
  const listRef = React.useRef<HTMLDivElement>(null);
  const [naming, setNaming] = React.useState(false);
  const [name, setName] = React.useState("");
  const current = target.kind === "folder" ? (lib.folders.find((f) => f.id === target.id)?.parent ?? null) : tree.folderOf(lib.folders, lib.placement, target.id);
  const blocked = target.kind === "folder" ? tree.subtree(lib.folders, target.id) : new Set<string>();
  const rows: { id: string | null; name: string; depth: number }[] = [{ id: null, name: "Library · top level", depth: 0 }];
  const walk = (parent: string | null, depth: number) => {
    for (const f of tree.childFolders(lib.folders, parent)) {
      if (blocked.has(f.id)) continue;
      rows.push({ id: f.id, name: f.name, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 1);

  React.useEffect(() => {
    listRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") return onClose();
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  };

  const create = async () => {
    if (!name.trim()) return setNaming(false);
    try {
      const { folder } = await api.post<{ folder: Folder }>("/api/folders", { name, parent: null });
      onPick(folder.id);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="picker move-picker" role="dialog" aria-modal="true" aria-label={`Move “${target.title}”`} onKeyDown={onKey}>
        <div className="picker-head">
          <b>Move to…</b>
          <span className="small muted ellipsis">{target.title}</span>
          <button className="icon modal-x" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="picker-list move-list" ref={listRef} role="listbox" aria-label="Folders">
          {rows.map((r) => (
            <button key={r.id ?? "top"} className="move-opt" role="option" aria-selected={r.id === current} disabled={r.id === current} style={{ paddingLeft: 14 + r.depth * INDENT_PX }} onClick={() => onPick(r.id)}>
              <Icon name={r.id ? "dir" : "book"} size={14} />
              <span className="label">{r.name}</span>
              {r.id === current && <span className="small muted">Here now</span>}
            </button>
          ))}
          {naming ? (
            <div className="move-new">
              <Icon name="dir" size={14} />
              <input
                className="field"
                autoFocus
                value={name}
                placeholder="Folder name"
                aria-label="New folder name"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void create();
                  if (e.key === "Escape") setNaming(false);
                }}
              />
              <button onClick={() => void create()} disabled={!name.trim()}>
                Create and move
              </button>
            </div>
          ) : (
            <button className="move-opt muted" onClick={() => setNaming(true)}>
              <Icon name="plus" size={14} />
              <span className="label">New folder…</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tree

/** Library search: titles, the text of every book, your notes and your questions. */
function useSearch(q: string): Hit[] | null {
  const [hits, setHits] = React.useState<Hit[] | null>(null);
  React.useEffect(() => {
    if (!q.trim()) return setHits(null);
    let live = true;
    const timer = setTimeout(() => {
      api
        .get<{ hits: Hit[] }>(`/api/search?q=${encodeURIComponent(q.trim())}`)
        .then((r) => live && setHits(r.hits))
        .catch(() => live && setHits([]));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return hits;
}

function Snippet({ text, at, length }: { text: string; at: number; length: number }) {
  if (!length || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + length)}</mark>
      {text.slice(at + length)}
    </>
  );
}

/** A "⋯" menu on a row; shown on hover or focus, always on touch screens. */
function RowMenu({ label, children }: { label: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const close = () => setOpen(false);
  return (
    <div className={`menu-wrap row-more${open ? " open" : ""}`}>
      <button className="icon" onClick={() => setOpen((x) => !x)} aria-expanded={open} aria-label={`More for ${label}`} title="More">
        <Icon name="more" size={15} />
      </button>
      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 29 }} onClick={close} />
          <div className="menu">{children(close)}</div>
        </>
      )}
    </div>
  );
}

/** What is being dragged, read back from the drag's data. */
function dragged(e: React.DragEvent): Target | null {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as Target;
  } catch {
    return null;
  }
}

/**
 * The whole library: search, tag filter and the folder tree. Used by the sidebar and,
 * on a phone where there is no sidebar, by the home page.
 */
export function LibraryTree({ path }: { path: string }) {
  const version = api.useLibraryVersion();
  const actions = useLibraryActions();
  const flows = api.useFetch<{ flows: api.FlowSummary[] }>("/api/flows", [version, path]);
  const books = api.useFetch<{ books: BookRow[] }>("/api/books", [version, path]);
  const served = api.useFetch<LibView>("/api/library", [version, path]);
  // A local copy so collapsing and renaming feel instant; the server's copy replaces it on every fetch.
  const [lib, setLib] = React.useState<LibView>(EMPTY);
  React.useEffect(() => void (served.data && setLib(served.data)), [served.data]);
  const [q, setQ] = React.useState("");
  const [tag, setTag] = React.useState<string | null>(null);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [dropAt, setDropAt] = React.useState<string | null>(null);
  const dragging = React.useRef<Target | null>(null);
  const hits = useSearch(q);

  const tagUse = new Map<string, number>();
  for (const b of books.data?.books ?? []) for (const t of new Set([...b.tags, ...b.innerTags])) tagUse.set(t, (tagUse.get(t) ?? 0) + 1);
  const tagList = [...tagUse.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, SIDEBAR_TAGS).map(([t]) => t);
  const tagOn = tag && tagUse.has(tag) ? tag : null;
  const all: Item[] = [
    ...(books.data?.books ?? []).map((b) => ({ kind: "book" as const, id: b.id, title: b.title, status: b.status, at: b.updatedAt, href: `/book/${b.id}`, tags: [...b.tags, ...b.innerTags] })),
    ...(flows.data?.flows ?? []).map((f) => ({ kind: "flow" as const, id: f.id, title: f.title, status: f.status, at: f.updatedAt, href: `/flow/${f.id}`, tags: [] })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const items = tagOn ? all.filter((x) => x.tags.includes(tagOn)) : all;
  const count = tree.counts(lib.folders, lib.placement, items.map((x) => x.id));
  const loaded = books.data && flows.data && served.data;

  const anyWorking = all.some((x) => x.status !== "ready" && x.status !== "error");
  React.useEffect(() => {
    if (!anyWorking) return;
    const timer = setInterval(() => api.libraryChanged(), WORKING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [anyWorking]);

  const patchFolder = (id: string, patch: Partial<Folder>) => {
    setLib((l) => ({ ...l, folders: l.folders.map((f) => (f.id === id ? { ...f, ...patch } : f)) }));
    void api.patch(`/api/folders/${id}`, patch).catch(() => api.libraryChanged());
  };

  const newFolder = async (parent: string | null) => {
    const { folder } = await api.post<{ folder: Folder }>("/api/folders", { name: NEW_FOLDER, parent });
    setLib((l) => ({ ...l, folders: [...l.folders.map((f) => (f.id === parent ? { ...f, collapsed: false } : f)), folder] }));
    if (parent && lib.folders.find((f) => f.id === parent)?.collapsed) patchFolder(parent, { collapsed: false });
    setRenaming(folder.id);
  };

  /** Drop handlers for a folder row, or the Library header (folder null). */
  const dropProps = (folder: string | null) => {
    const key = folder ?? "top";
    /** A folder can't go inside itself or its own subfolders. */
    const ok = (t: Target | null) => Boolean(t) && (t!.kind !== "folder" || !(folder && tree.subtree(lib.folders, t!.id).has(folder)));
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!ok(dragging.current)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (dropAt !== key) setDropAt(key);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropAt((d) => (d === key ? null : d));
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setDropAt(null);
        const t = dragged(e) ?? dragging.current;
        dragging.current = null;
        if (t && ok(t)) void actions.place(t, folder);
      },
    };
  };

  const dragProps = (t: Target) => ({
    draggable: renaming !== t.id,
    onDragStart: (e: React.DragEvent) => {
      dragging.current = t;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(t));
      e.dataTransfer.setData("text/plain", t.title);
    },
    onDragEnd: () => {
      dragging.current = null;
      setDropAt(null);
    },
  });

  const renderItem = (x: Item, depth: number) => (
    <div key={x.id} className={`item tree-row${path === x.href ? " selected" : ""}`} data-id={x.id} role="treeitem" aria-selected={path === x.href} {...dragProps({ kind: x.kind, id: x.id, title: x.title })}>
      <a className="tree-main" {...router.linkProps(x.href)} style={{ paddingLeft: 12 + depth * INDENT_PX }} draggable={false}>
        <span className={`dot ${statusDot(x.status)}`} />
        <span className="label">{x.title}</span>
      </a>
      <RowMenu label={x.title}>
        {(close) => (
          <>
            <button onClick={() => (close(), actions.moveTo({ kind: x.kind, id: x.id, title: x.title }))}>
              <Icon name="dir" />
              Move to…
            </button>
            <button style={{ color: "var(--red)" }} onClick={() => (close(), actions.remove({ kind: x.kind, id: x.id, title: x.title }))}>
              <Icon name="trash" />
              Delete
            </button>
          </>
        )}
      </RowMenu>
    </div>
  );

  const renderFolder = (f: Folder, depth: number): React.ReactNode => {
    const n = count.get(f.id) ?? 0;
    // A filter shows only folders with matches, opened, so every match is in view.
    if (tagOn && !n) return null;
    const open = Boolean(tagOn) || !f.collapsed;
    return (
      <React.Fragment key={f.id}>
        <div className={`item tree-row folder-row${dropAt === f.id ? " drop" : ""}`} data-id={f.id} role="treeitem" aria-expanded={open} {...dragProps({ kind: "folder", id: f.id, title: f.name })} {...dropProps(f.id)}>
          {renaming === f.id ? (
            <span className="tree-main" style={{ paddingLeft: 12 + depth * INDENT_PX }}>
              <Icon name="chevron" size={12} className={`twist${open ? " open" : ""}`} />
              <Icon name="dir" size={15} />
              <RenameInput
                value={f.name}
                onDone={(name) => {
                  setRenaming(null);
                  if (name && name !== f.name) patchFolder(f.id, { name });
                }}
              />
            </span>
          ) : (
            <button className="tree-main" style={{ paddingLeft: 12 + depth * INDENT_PX }} onClick={() => !tagOn && patchFolder(f.id, { collapsed: !f.collapsed })} onDoubleClick={() => setRenaming(f.id)} aria-label={`${f.name}, ${plural(n, "item")}`}>
              <Icon name="chevron" size={12} className={`twist${open ? " open" : ""}`} />
              <Icon name="dir" size={15} />
              <span className="label">{f.name}</span>
              <span className="sub">{n || ""}</span>
            </button>
          )}
          <RowMenu label={f.name}>
            {(close) => (
              <>
                <button onClick={() => (close(), void newFolder(f.id))}>
                  <Icon name="plus" />
                  New folder inside
                </button>
                <button onClick={() => (close(), setRenaming(f.id))}>
                  <Icon name="pencil" />
                  Rename
                </button>
                <button onClick={() => (close(), actions.moveTo({ kind: "folder", id: f.id, title: f.name }))}>
                  <Icon name="dir" />
                  Move to…
                </button>
                <button style={{ color: "var(--red)" }} onClick={() => (close(), actions.removeFolder(f))}>
                  <Icon name="trash" />
                  Delete
                </button>
              </>
            )}
          </RowMenu>
        </div>
        {open && (
          <div role="group">
            {tree.childFolders(lib.folders, f.id).map((c) => renderFolder(c, depth + 1))}
            {items.filter((x) => tree.folderOf(lib.folders, lib.placement, x.id) === f.id).map((x) => renderItem(x, depth + 1))}
            {!tagOn && n === 0 && tree.childFolders(lib.folders, f.id).length === 0 && (
              <div className="tree-empty" style={{ paddingLeft: 12 + (depth + 1) * INDENT_PX + 20 }}>
                Empty. Drag books here.
              </div>
            )}
          </div>
        )}
      </React.Fragment>
    );
  };

  const top = items.filter((x) => tree.folderOf(lib.folders, lib.placement, x.id) === null);
  const shownFolders = tree.childFolders(lib.folders, null);

  return (
    <>
      <div className="side-search">
        <Icon name="search" size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")} placeholder="Search your library" aria-label="Search your library" />
        {q && (
          <button className="icon" onClick={() => setQ("")} aria-label="Clear search">
            <Icon name="x" size={13} />
          </button>
        )}
      </div>
      {!hits && tagList.length > 0 && (
        <div className="tag-filter side-tags" role="group" aria-label="Filter the library by tag">
          {tagList.map((t) => (
            <button key={t} className={`tag${tagOn === t ? " on" : ""}`} aria-pressed={tagOn === t} onClick={() => setTag(tagOn === t ? null : t)}>
              #{t}
            </button>
          ))}
        </div>
      )}
      {hits ? (
        <div className="list hits">
          {hits.length === 0 && <div className="empty-side">Nothing matches “{q}”.</div>}
          {hits.map((h, i) => {
            const where = tree.pathTo(lib.folders, tree.folderOf(lib.folders, lib.placement, h.bookId)).map((f) => f.name);
            return (
              <a key={i} className="item hit" {...router.linkProps(`/book/${h.bookId}${h.blockId ? `?at=${h.blockId}` : h.chapterId ? `?ch=${h.chapterId}` : ""}`)} style={{ textDecoration: "none" }}>
                <Icon name={HIT_ICON[h.kind]} size={13} />
                <span className="hit-body">
                  <span className="hit-book">{h.bookTitle}</span>
                  {where.length > 0 && <span className="hit-where">{where.join(" / ")}</span>}
                  {h.kind !== "book" && h.snippet && (
                    <span className="hit-snip">
                      <Snippet text={h.snippet} at={h.at} length={h.length} />
                    </span>
                  )}
                </span>
              </a>
            );
          })}
        </div>
      ) : (
        <>
          <div className={`group tree-head${dropAt === "top" ? " drop" : ""}`} {...dropProps(null)}>
            <span>{tagOn ? `Tagged #${tagOn}` : "Library"}</span>
            <span className="spacer" />
            {!tagOn && (
              <button className="icon" onClick={() => void newFolder(null)} aria-label="New folder" title="New folder">
                <Icon name="dir-plus" size={15} />
              </button>
            )}
          </div>
          <div className="list tree" role="tree" aria-label="Library">
            {loaded && items.length === 0 && tagOn && <div className="empty-side">Nothing tagged #{tagOn}.</div>}
            {loaded && all.length === 0 && shownFolders.length === 0 && <div className="empty-side">What you learn shows up here, with your notes.</div>}
            {shownFolders.map((f) => renderFolder(f, 0))}
            {top.map((x) => renderItem(x, 0))}
          </div>
        </>
      )}
    </>
  );
}

function RenameInput({ value, onDone }: { value: string; onDone: (name: string | null) => void }) {
  const [v, setV] = React.useState(value);
  const done = React.useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name?.trim() || null);
  };
  return (
    <input
      className="rename"
      autoFocus
      onFocus={(e) => e.target.select()}
      value={v}
      aria-label="Folder name"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(v);
        if (e.key === "Escape") finish(null);
      }}
    />
  );
}
