/**
 * Pure helpers for the library's folder tree, shared by the web app and its tests.
 * A folder's `parent` is null at the top level; an item's folder comes from `placement`.
 */

export interface FolderLike {
  id: string;
  name: string;
  parent: string | null;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The folders directly inside `parent` (null: the top level), by name. Empty input gives `[]`. */
export function childFolders<T extends FolderLike>(folders: readonly T[], parent: string | null): T[] {
  const ids = new Set(folders.map((f) => f.id));
  // A folder whose parent is gone shows at the top level rather than vanishing.
  const at = (f: T) => (f.parent && ids.has(f.parent) ? f.parent : null);
  return folders.filter((f) => at(f) === parent).sort((a, b) => byName.compare(a.name, b.name));
}

/** The folder and every folder inside it, at any depth. */
export function subtree(folders: readonly FolderLike[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) {
      if (f.parent && out.has(f.parent) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

/** The folder an item sits in, or null for the top level (also when its folder is gone). */
export function folderOf(folders: readonly FolderLike[], placement: Record<string, string>, itemId: string): string | null {
  const at = placement[itemId];
  return at && folders.some((f) => f.id === at) ? at : null;
}

/** From the top-level folder down to `id`; `[]` for the top level or an unknown id. */
export function pathTo<T extends FolderLike>(folders: readonly T[], id: string | null): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (let f = folders.find((x) => x.id === id); f && !seen.has(f.id); f = folders.find((x) => x.id === f!.parent)) {
    seen.add(f.id);
    out.unshift(f);
  }
  return out;
}

/**
 * How many of `itemIds` each folder holds, counting folders inside it.
 *
 * @returns Folder id to count; folders holding none are absent.
 */
export function counts(folders: readonly FolderLike[], placement: Record<string, string>, itemIds: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const item of itemIds) {
    for (const f of pathTo(folders, folderOf(folders, placement, item))) out.set(f.id, (out.get(f.id) ?? 0) + 1);
  }
  return out;
}
