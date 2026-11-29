/**
 * Changing a book after it is written: a bar under any part to have AI expand,
 * simplify, fix or add to it; editing text by hand; revising a chapter; the
 * history of changes with one-click undo.
 */
import * as React from "react";
import type * as schema from "../../../src/shared/schema";
import * as api from "../lib/api";
import * as hash from "../lib/hash";
import * as toastLib from "../lib/toast";
import { Icon } from "./Icon";

/** How long the "Undo" pill stays after a change lands. */
const UNDO_PILL_MS = 14_000;

export interface Target {
  chapterId: string;
  blockId: string;
  quote?: string;
  stepId?: string;
}

type Set = (b: schema.Book) => void;

const ACTIONS: { action: schema.RefineAction; label: string; icon: string; title: string }[] = [
  { action: "expand", label: "Expand", icon: "layers", title: "Add the missing detail, keep what is right" },
  { action: "simpler", label: "Simpler", icon: "brain", title: "Same facts, said more simply" },
  { action: "example", label: "Add example", icon: "code", title: "Add a worked example after this" },
  { action: "diagram", label: "Add diagram", icon: "workflow", title: "Draw this as a diagram you can play" },
];

/** Whether a part's text can be changed by hand (diagram steps can, one at a time). */
export function editable(block: schema.Block, stepId?: string): boolean {
  return block.type === "markdown" || block.type === "callout" || block.type === "code" || (block.type === "scene" && Boolean(stepId));
}

function findStep(block: schema.Block, stepId?: string): schema.Step | undefined {
  if (block.type !== "scene" || !stepId) return undefined;
  return [...block.scene.steps, ...(block.scene.branches ?? []).flatMap((b) => b.steps)].find((s) => s.id === stepId);
}

/**
 * The bar that opens under a part: one click to expand, simplify, add an
 * example or a diagram; "It's wrong" to have it checked and fixed; or say
 * anything. Keep, edit by hand and delete sit at the end.
 */
export function RefineBar(props: { book: schema.Book; block: schema.Block; target: Target; set: Set; onEdit: () => void; onClose: () => void }) {
  const { book, block, target } = props;
  const toast = toastLib.useToast();
  const [text, setText] = React.useState("");
  const [fixing, setFixing] = React.useState(false);
  const [sending, setSending] = React.useState<schema.RefineAction | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const kept = book.kept.includes(block.id);
  const step = findStep(block, target.stepId);
  const canDelete = !(block.type === "scene" && book.chapters.find((c) => c.id === target.chapterId)?.kind === "lead");

  React.useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [props.onClose]);

  const send = async (action: schema.RefineAction, instruction = text) => {
    if (action === "custom" && !instruction.trim()) return;
    setSending(action);
    try {
      const res = await api.post<{ book: schema.Book }>(`/api/books/${book.id}/blocks/${block.id}/refine`, {
        chapterId: target.chapterId,
        action,
        instruction: instruction.trim() || undefined,
        quote: target.quote,
        stepId: target.stepId,
      });
      props.set(res.book);
      props.onClose();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSending(null);
    }
  };
  const keep = async () => {
    try {
      props.set((await api.patch<{ book: schema.Book }>(`/api/books/${book.id}/blocks/${block.id}`, { chapterId: target.chapterId, kept: !kept })).book);
      toast(kept ? "No longer kept." : "Kept. Rewrites leave this part as it is.");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async () => {
    try {
      props.set((await api.del<{ book: schema.Book }>(`/api/books/${book.id}/blocks/${block.id}?chapterId=${encodeURIComponent(target.chapterId)}`)).book);
      props.onClose();
      toast("Deleted. Undo it from History.");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const focus = target.quote ? `“${target.quote}”` : step ? `Step: ${step.label}` : "";
  return (
    <div className="refine-bar" role="group" aria-label="Change this part">
      {focus && <div className="refine-focus">{focus}</div>}
      <div className="refine-row">
        {ACTIONS.map((a) => (
          <button key={a.action} className="refine-chip" disabled={!!sending} title={a.title} onClick={() => void send(a.action)}>
            {sending === a.action ? <span className="spinner" style={{ width: 12, height: 12 }} /> : <Icon name={a.icon} size={13} />}
            {a.label}
          </button>
        ))}
        <button
          className={`refine-chip${fixing ? " on" : ""}`}
          disabled={!!sending}
          title="Have it checked and corrected"
          onClick={() => {
            setFixing((x) => !x);
            inputRef.current?.focus();
          }}
        >
          <Icon name="target" size={13} />
          It's wrong
        </button>
        <span className="spacer" />
        <button className={`icon${kept ? " on kept" : ""}`} onClick={() => void keep()} title={kept ? "Kept: rewrites leave it as it is. Click to unkeep." : "Keep this: rewrites leave it as it is"} aria-label="Keep this">
          <Icon name="check" size={15} />
        </button>
        {editable(block, target.stepId) && (
          <button className="icon" onClick={props.onEdit} title="Edit the text yourself" aria-label="Edit">
            <Icon name="pencil" size={15} />
          </button>
        )}
        {canDelete && (
          <button className="icon" onClick={() => void remove()} title="Delete this part" aria-label="Delete">
            <Icon name="trash" size={15} />
          </button>
        )}
        <button className="icon" onClick={props.onClose} title="Close" aria-label="Close">
          <Icon name="x" size={15} />
        </button>
      </div>
      <form
        className="change-box"
        onSubmit={(e) => {
          e.preventDefault();
          void send(fixing ? "fix" : "custom");
        }}
      >
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={fixing ? "What's wrong? (optional: it will check anyway)" : "Or say what to change, e.g. explain why the lock is needed"}
          autoFocus
          aria-label="What to change"
        />
        <button className="primary" disabled={!!sending || (!fixing && !text.trim())}>
          {sending === "custom" || sending === "fix" ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="wand" />}
          {fixing ? "Fix it" : "Change"}
        </button>
      </form>
    </div>
  );
}

/** Editing a part's text by hand, in place. ⌘↩ saves, Esc cancels. */
export function BlockEditor(props: { book: schema.Book; block: schema.Block; target: Target; set: Set; onDone: () => void }) {
  const { block, target } = props;
  const toast = toastLib.useToast();
  const step = findStep(block, target.stepId);
  const [md, setMd] = React.useState(block.type === "markdown" || block.type === "callout" ? block.md : block.type === "code" ? block.code : step?.narration ?? "");
  const [title, setTitle] = React.useState(block.type === "callout" ? block.title ?? "" : step?.label ?? "");
  const [saving, setSaving] = React.useState(false);
  // The part as it was when the editor opened: saving over a change made since (by AI, or another tab) is refused.
  const base = React.useRef<Promise<string> | null>(null);
  base.current ??= hash.blockHash(block);
  const save = async () => {
    setSaving(true);
    try {
      const body =
        block.type === "code"
          ? { code: md }
          : block.type === "scene"
            ? { stepId: target.stepId, label: title, narration: md }
            : { md, title: block.type === "callout" ? title : undefined };
      props.set((await api.patch<{ book: schema.Book }>(`/api/books/${props.book.id}/blocks/${block.id}`, { chapterId: target.chapterId, baseHash: await base.current, ...body })).book);
      props.onDone();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
    if (e.key === "Escape") props.onDone();
  };
  const titled = block.type === "callout" || block.type === "scene";
  return (
    <div className="block-editor" onKeyDown={keys}>
      {titled && <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={block.type === "scene" ? "Step label" : "Title (optional)"} aria-label="Title" />}
      <textarea
        className={block.type === "code" ? "code" : ""}
        value={md}
        onChange={(e) => setMd(e.target.value)}
        autoFocus
        rows={Math.min(24, Math.max(4, md.split("\n").length + 1))}
        aria-label="Text"
        spellCheck={block.type !== "code"}
      />
      <div className="row" style={{ gap: 6 }}>
        <span className="small muted">{block.type === "code" ? "Code" : "Markdown"} · ⌘↩ to save</span>
        <span className="spacer" />
        <button className="text" onClick={props.onDone}>
          Cancel
        </button>
        <button className="primary" disabled={saving} onClick={() => void save()}>
          Save
        </button>
      </div>
    </div>
  );
}

/** "Revise this chapter…": one instruction for the whole chapter; kept parts stay as they are. */
export function ChapterRevise(props: { book: schema.Book; chapter: schema.Chapter; set: Set; onClose: () => void }) {
  const toast = toastLib.useToast();
  const [text, setText] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const kept = props.chapter.blocks.filter((b) => props.book.kept.includes(b.id)).length;
  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    try {
      props.set((await api.post<{ book: schema.Book }>(`/api/books/${props.book.id}/chapters/${props.chapter.id}/revise`, { instruction: text })).book);
      props.onClose();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="refine-bar chapter-revise">
      <form
        className="change-box"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && props.onClose()}
          placeholder="Revise this chapter, e.g. more on failure cases, less history"
          autoFocus
          aria-label="How to revise this chapter"
        />
        <button className="primary" disabled={sending || !text.trim()}>
          {sending ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="wand" />}
          Revise
        </button>
        <button type="button" className="icon" onClick={props.onClose} aria-label="Close">
          <Icon name="x" size={15} />
        </button>
      </form>
      <div className="small muted" style={{ padding: "6px 4px 0" }}>
        {kept ? `${kept === 1 ? "The part you kept stays" : `The ${kept} parts you kept stay`} word for word.` : "Tip: keep the parts you like first (✓ on a part), and they stay word for word."} Your notes stay attached.
      </div>
    </div>
  );
}

/** A part being changed right now, or why the change failed. */
export function RevisingLine({ book, entry, set }: { book: schema.Book; entry: schema.Revising; set: Set }) {
  const toast = toastLib.useToast();
  const act = (what: "dismiss" | "stop" | "retry") =>
    void api
      .post<{ book: schema.Book }>(`/api/books/${book.id}/revising/${what}`, { chapterId: entry.chapterId, blockId: entry.blockId })
      .then((r) => set(r.book))
      .catch((e: Error) => toast(e.message));
  if (!entry.error)
    return (
      <div className="revising-line">
        <span className="spinner" style={{ width: 13, height: 13 }} />
        <span style={{ flex: 1 }}>{entry.label}…</span>
        <button className="text small" onClick={() => act("stop")} title="Stop this change; the part stays as it was">
          Stop
        </button>
      </div>
    );
  return (
    <div className="error-line" style={{ margin: "6px 0" }}>
      <Icon name="x" />
      <span style={{ flex: 1 }}>
        {entry.label} didn't work: {entry.error}
      </span>
      {entry.request && (
        <button className="text" onClick={() => act("retry")}>
          Try again
        </button>
      )}
      <button className="text" onClick={() => act("dismiss")}>
        Dismiss
      </button>
    </div>
  );
}

function ago(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/**
 * Undoes (or redoes) one change. When its part was changed again since, the
 * reason comes back with `changedSince` so History can offer the whole chapter.
 */
async function restore(book: schema.Book, v: schema.Version, set: Set, toast: (t: string) => void, whole = false): Promise<{ changedSince?: boolean }> {
  try {
    set((await api.post<{ book: schema.Book }>(`/api/books/${book.id}/versions/${v.id}/restore`, whole ? { whole } : undefined)).book);
    toast(v.undid ? "Redone." : "Undone. You can redo it from History.");
    return {};
  } catch (e) {
    if (e instanceof api.ApiError && e.code === "changed-since") return { changedSince: true };
    toast((e as Error).message);
    return {};
  }
}

/** Later changes to the same chapter, which putting back the whole chapter would also undo. */
function laterIn(book: schema.Book, v: schema.Version): number {
  const i = book.versions.indexOf(v);
  return book.versions.slice(i + 1).filter((x) => x.chapterId === v.chapterId).length;
}

/** Every change made to the book, newest first; any of them can be undone. */
export function HistoryPanel({ book, set, onShow }: { book: schema.Book; set: Set; onShow: (chapterId: string) => void }) {
  const toast = toastLib.useToast();
  const [blocked, setBlocked] = React.useState<string | null>(null);
  const list = [...book.versions].reverse();
  if (!list.length)
    return (
      <div className="margin-empty">
        <b>No changes yet.</b>
        <br />
        Hover any part and press <Icon name="wand" size={12} /> to expand it, simplify it, fix it or add an example. Every change shows up here, and you can undo it.
      </div>
    );
  return (
    <>
      {list.map((v) => {
        const chapter = book.chapters.find((c) => c.id === v.chapterId);
        const later = laterIn(book, v);
        // Without a recorded part (a chapter rewrite), undo puts back the whole chapter.
        const wholeOnly = !v.change && later > 0;
        const undo = async (whole = false) => {
          setBlocked(null);
          if ((await restore(book, v, set, toast, whole)).changedSince) setBlocked(v.id);
        };
        return (
          <div key={v.id} className="card version">
            <div className="v-label">{v.label}</div>
            {v.summary && <div className="v-sum">{v.summary}</div>}
            <div className="v-row small muted">
              <button className="text small v-ch" onClick={() => onShow(v.chapterId)} title="Show the chapter">
                {chapter?.kind === "lead" ? "Opening" : chapter?.title ?? "Chapter"}
              </button>
              <span className="v-at">· {ago(v.at)}</span>
              <span className="spacer" />
              <button
                className="secondary small"
                disabled={!chapter}
                onClick={() => void undo()}
                title={v.undid ? "Do this change again" : wholeOnly ? `Put the chapter back as it was before this; also undoes ${later} later change${later === 1 ? "" : "s"}` : "Undo just this change"}
              >
                <Icon name="retry" size={13} />
                {v.undid ? "Redo" : "Undo"}
              </button>
            </div>
            {wholeOnly && blocked !== v.id && (
              <div className="v-warn small">
                Undoing this also undoes {later} later change{later === 1 ? "" : "s"} in this chapter.
              </div>
            )}
            {blocked === v.id && (
              <div className="v-warn small">
                This part was changed again after that.{" "}
                <button className="text small" onClick={() => void undo(true)}>
                  Put back the whole chapter
                </button>
                {later > 0 && ` (also undoes ${later} later change${later === 1 ? "" : "s"})`}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/** A short-lived pill after each change: what changed, and Undo. */
export function UndoPill({ book, set, onHistory }: { book: schema.Book; set: Set; onHistory: () => void }) {
  const toast = toastLib.useToast();
  const latest = book.versions[book.versions.length - 1];
  const seen = React.useRef(latest?.id);
  const [shown, setShown] = React.useState<schema.Version | null>(null);
  React.useEffect(() => {
    if (!latest || latest.id === seen.current) return;
    seen.current = latest.id;
    if (latest.undid !== undefined || latest.label.startsWith("Before going back")) return;
    setShown(latest);
    const timer = setTimeout(() => setShown(null), UNDO_PILL_MS);
    return () => clearTimeout(timer);
  }, [latest?.id]);
  if (!shown) return null;
  return (
    <div className="undo-pill" role="status">
      <Icon name="check" size={14} />
      <span className="u-text">{shown.summary || shown.label}</span>
      <button className="text" onClick={() => (setShown(null), void restore(book, shown, set, toast))}>
        Undo
      </button>
      <button className="text" onClick={() => (setShown(null), onHistory())}>
        History
      </button>
    </div>
  );
}
