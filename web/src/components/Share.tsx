/**
 * The Share dialog: what goes in (nothing personal unless turned on), then an
 * HTML file anyone can open, or a link from a secret gist on the reader's GitHub.
 */
import * as React from "react";
import type * as schema from "../../../src/shared/schema";
import * as api from "../lib/api";
import * as toastLib from "../lib/toast";
import { Icon } from "./Icon";

type Options = schema.Published["includes"];
type Key = keyof Options;

interface Status {
  gh: { ok: boolean; login?: string; why?: string };
  viewer: string;
}

/** Query string for the download: only the parts turned on. */
export function shareQuery(opts: Options): string {
  const on = (Object.keys(opts) as Key[]).filter((k) => opts[k]);
  return on.length ? `?${on.map((k) => `${k}=1`).join("&")}` : "";
}

/** What the book holds that the sharer might include, so empty choices aren't offered. */
export function shareCounts(book: schema.Book): Record<Key, number> {
  const tagCount = book.tags.length + book.chapters.reduce((n, c) => n + c.tags.length, 0) + book.notes.reduce((n, x) => n + x.tags.length, 0);
  return {
    notes: book.notes.length,
    tags: tagCount,
    threads: book.threads.filter((t) => t.status === "done").length,
    excerpts: book.sources.filter((s) => (s.kind === "session" || s.kind === "code" || s.kind === "commit") && s.excerpt).length,
  };
}

const LABEL: Record<Key, string> = {
  notes: "My notes and highlights",
  tags: "Tags",
  threads: "Questions I asked",
  excerpts: "Agent session and code excerpts",
};

function same(a: Options, b: Options): boolean {
  return a.notes === b.notes && a.tags === b.tags && a.threads === b.threads && a.excerpts === b.excerpts;
}

export function ShareDialog({ book, onClose }: { book: schema.Book; onClose: () => void }) {
  const toast = toastLib.useToast();
  const status = api.useFetch<Status>("/api/share/status");
  const [opts, setOpts] = React.useState<Options>(
    book.published?.includes ?? {
      notes: false,
      tags: false,
      threads: false,
      excerpts: false,
    },
  );
  const [busy, setBusy] = React.useState<"" | "publish" | "unpublish">("");
  const [error, setError] = React.useState("");
  const counts = shareCounts(book);
  const keys = (Object.keys(LABEL) as Key[]).filter((k) => counts[k] > 0);
  const pub = book.published;
  const gh = status.data?.gh;

  React.useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const publish = async () => {
    setBusy("publish");
    setError("");
    try {
      await api.post(`/api/books/${book.id}/publish`, opts);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const unpublish = async () => {
    setBusy("unpublish");
    setError("");
    try {
      await api.del(`/api/books/${book.id}/publish`);
      toast("Link removed. It no longer opens.");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const copy = async () => {
    if (!pub) return;
    try {
      await navigator.clipboard.writeText(pub.url);
      toast("Link copied");
    } catch {
      toast("Select the link and copy it.");
    }
  };

  const linkLine = !status.data
    ? "Checking GitHub…"
    : !gh?.ok
      ? gh?.why
      : pub
        ? `A secret gist on @${pub.owner}. Anyone with the link can read it.`
        : `A secret gist on your GitHub (@${gh.login}). Not listed or searchable; anyone with the link can read it.`;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="confirm share" role="dialog" aria-modal="true" aria-label="Share">
        <button className="icon modal-x" onClick={onClose} aria-label="Close">
          <Icon name="x" />
        </button>
        <b>Share</b>
        <p>
          Chapters, diagrams and sources go in.
          {keys.length > 0 ? " Add anything of yours:" : " Nothing personal is in this book."}
        </p>
        {keys.length > 0 && (
          <div className="share-opts">
            {keys.map((k) => (
              <label key={k} className="opt">
                <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts((o) => ({ ...o, [k]: e.target.checked }))} />
                <span>{LABEL[k]}</span>
                <span className="muted small">{counts[k]}</span>
              </label>
            ))}
          </div>
        )}
        <p className="small muted">Local file paths and anything that looks like a key are always taken out.</p>

        <div className="share-way">
          <Icon name="file" className="muted" />
          <div>
            <div>HTML file</div>
            <div className="small muted">One file. Opens in any browser, even offline.</div>
          </div>
          <button className="secondary" onClick={() => (window.location.href = `/api/books/${book.id}/export${shareQuery(opts)}`)}>
            <Icon name="download" />
            Download
          </button>
        </div>

        <div className="share-way">
          <Icon name="link" className="muted" />
          <div>
            <div>Link</div>
            <div className="small muted share-line">{linkLine}</div>
          </div>
          {!pub ? (
            <button className="secondary" disabled={!gh?.ok || !!busy} onClick={() => void publish()}>
              {busy === "publish" ? "Creating…" : "Create link"}
            </button>
          ) : (
            <button className="secondary" disabled={!gh?.ok || !!busy} onClick={() => void publish()} title="Publish your latest edits and choices to the same link">
              {busy === "publish" ? "Updating…" : "Update"}
            </button>
          )}
        </div>

        {pub && (
          <div className="share-link">
            <input className="field" readOnly value={pub.url} onFocus={(e) => e.target.select()} aria-label="Share link" />
            <button className="secondary" onClick={() => void copy()}>
              <Icon name="copy" />
              Copy
            </button>
            <button className="text danger" disabled={!!busy} onClick={() => void unpublish()}>
              {busy === "unpublish" ? "Removing…" : "Unpublish"}
            </button>
          </div>
        )}
        {pub && !same(opts, pub.includes) && <p className="small muted">The link still has your earlier choices. Update to change it.</p>}
        {error && <div className="error-line">{error}</div>}
      </div>
    </div>
  );
}
