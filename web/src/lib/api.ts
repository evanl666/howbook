/**
 * The browser's view of the HowBook server: typed fetch helpers and a hook
 * that keeps a book or flow live over server-sent events.
 */
import * as React from "react";
import type * as schema from "../../../src/shared/schema";

export interface ProviderStatus {
  id: string;
  label: string;
  ok: boolean;
  reason?: string;
}

export interface FlowSummary {
  id: string;
  title: string;
  origin: schema.FlowOrigin;
  status: schema.Flow["status"];
  updatedAt: string;
  steps: number;
  actors: number;
}

export interface ReviewCard {
  bookId: string;
  bookTitle: string;
  note: schema.Note;
  chapterTitle: string;
  context: string;
}

/** An API failure with the server's one-line reason, and a code when the page can act on it (e.g. "changed-since"). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(text.trim() || `HowBook answered ${res.status}.`);
  }
  if (!res.ok) {
    const err = data as { error?: string; code?: string };
    throw new ApiError(err.error ?? `HowBook answered ${res.status}.`, err.code);
  }
  return data as T;
}

export const get = <T>(path: string) => call<T>("GET", path);
export const post = <T>(path: string, body: unknown = {}) => call<T>("POST", path, body);
export const patch = <T>(path: string, body: unknown) => call<T>("PATCH", path, body);
export const del = <T>(path: string) => call<T>("DELETE", path);

/** Listeners told when the library (lists of books and flows) may have changed. */
const libraryListeners = new Set<() => void>();
export function libraryChanged(): void {
  for (const l of libraryListeners) l();
}
export function useLibraryVersion(): number {
  const [v, setV] = React.useState(0);
  React.useEffect(() => {
    const l = () => setV((x) => x + 1);
    libraryListeners.add(l);
    return () => void libraryListeners.delete(l);
  }, []);
  return v;
}

/**
 * Loads `/api/<kind>s/<id>` and keeps it current from its event stream.
 *
 * @returns The document (undefined while loading), an error line, and a setter
 *   for applying a response before the stream catches up.
 */
export function useLive<T>(kind: "book" | "flow", id: string): { doc: T | undefined; error: string; set: (doc: T) => void } {
  const [doc, setDoc] = React.useState<T>();
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    setDoc(undefined);
    setError("");
    const source = new EventSource(`/api/${kind}s/${encodeURIComponent(id)}/events`);
    source.onmessage = (e) => {
      const data = JSON.parse(e.data) as Record<string, T>;
      if (data[kind]) setDoc((prev) => newer(prev, data[kind]!));
    };
    source.addEventListener("error", (e) => {
      const data = (e as MessageEvent).data;
      if (typeof data === "string") {
        setError(`This ${kind} does not exist (any more).`);
        source.close();
      }
    });
    return () => source.close();
  }, [kind, id]);
  const set = React.useCallback((next: T) => setDoc((prev) => newer(prev, next)), []);
  return { doc, error, set };
}

/**
 * The later of two saves of one document, by `updatedAt`. A reply to a request
 * can arrive after the live feed already brought a later save (a change that
 * failed at once); the older one must not win.
 */
export function newer<T>(prev: T | undefined, next: T): T {
  const at = (d: T | undefined) => (d as { updatedAt?: string } | undefined)?.updatedAt ?? "";
  return prev && at(next) && at(next) < at(prev) ? prev : next;
}

/** Fetches once per `deps` change; `reload` fetches again. */
export function useFetch<T>(path: string | null, deps: unknown[] = []): { data: T | undefined; error: string; reload: () => void } {
  const [data, setData] = React.useState<T>();
  const [error, setError] = React.useState("");
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    if (!path) return;
    let live = true;
    get<T>(path)
      .then((d) => live && (setData(d), setError("")))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, n, ...deps]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

/** Sends a file to the browser's downloads. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
