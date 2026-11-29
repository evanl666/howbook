import * as React from "react";
import type * as schema from "../../../src/shared/schema";
import * as api from "../lib/api";
import { Icon } from "./Icon";

type Set = (b: schema.Book) => void;

/**
 * The book's outline while it is being written: every planned chapter in order, with
 * its state. Chapters not written yet can be renamed or dropped, and new ones added;
 * the writer picks the changes up as it goes.
 */
export function OutlineCard(props: { book: schema.Book; set: Set; onToast: (t: string) => void; onOpen: (chapterId: string) => void }) {
  const { book, set, onToast } = props;
  const body = book.chapters.filter((c) => c.kind !== "lead");
  const rename = (c: schema.Chapter, title: string) => {
    if (!title.trim() || title.trim() === c.title) return;
    api.patch<{ book: schema.Book }>(`/api/books/${book.id}/chapters/${c.id}`, { title }).then((r) => set(r.book), (e: Error) => onToast(e.message));
  };
  const drop = (c: schema.Chapter) =>
    api.del<{ book: schema.Book }>(`/api/books/${book.id}/chapters/${c.id}`).then((r) => r && set(r.book), (e: Error) => onToast(e.message));
  return (
    <section className="outline-card" aria-label="Outline">
      <div className="outline-head">
        <b>Outline</b>
        <span className="muted small">{book.guide ? "Steps are written in order." : "Chapters are written in order."} Rename, drop or add any that aren't written yet.</span>
      </div>
      <ol className="outline-list">
        {body.map((c, i) => (
          <li key={c.id} className={`outline-row ${c.status}`}>
            <span className="n">{i + 1}</span>
            {c.status === "done" ? (
              <button className="text outline-title" onClick={() => props.onOpen(c.id)}>
                {c.title}
              </button>
            ) : (
              <input
                key={c.title}
                className="outline-title"
                defaultValue={c.title}
                aria-label={`Chapter ${i + 1} title`}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") (e.currentTarget.value = c.title), e.currentTarget.blur();
                }}
                onBlur={(e) => rename(c, e.currentTarget.value)}
              />
            )}
            <span className="outline-state small muted">
              {c.status === "done" ? <span className="dot done" /> : c.status === "writing" ? <span className="dot working" /> : c.status === "error" ? <span className="dot failed" /> : <span className="dot pending" />}
              {c.status === "done" ? "Ready" : c.status === "writing" ? "Writing" : c.status === "error" ? "Failed" : "Next"}
            </span>
            {c.status !== "done" ? (
              <button className="icon" title="Drop this chapter" aria-label={`Drop chapter ${i + 1}`} onClick={() => void drop(c)}>
                <Icon name="x" size={14} />
              </button>
            ) : (
              <span className="outline-spacer" />
            )}
          </li>
        ))}
      </ol>
      <AddChapter book={book} set={set} onToast={onToast} inline />
    </section>
  );
}

/** "Add a chapter": a quiet button that opens a title and an optional focus line. */
export function AddChapter(props: { book: schema.Book; set: Set; onToast: (t: string) => void; inline?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [goal, setGoal] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const add = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ book: schema.Book }>(`/api/books/${props.book.id}/chapters`, { title, goal: goal || undefined });
      props.set(r.book);
      setTitle("");
      setGoal("");
      setOpen(false);
    } catch (e) {
      props.onToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button className={`text add-chapter${props.inline ? " inline" : ""}`} onClick={() => setOpen(true)}>
        <Icon name="plus" size={14} />
        Add a chapter
      </button>
    );
  return (
    <form
      className={`add-chapter-form${props.inline ? " inline" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <input className="field" autoFocus placeholder="Chapter title, e.g. Cost control and budgets" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="New chapter title" />
      <input className="field" placeholder="What it should cover (optional)" value={goal} onChange={(e) => setGoal(e.target.value)} aria-label="What the new chapter should cover" />
      <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
        <button type="button" className="text" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!title.trim() || busy}>
          {busy ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="plus" size={14} />}
          Add and write it
        </button>
      </div>
    </form>
  );
}
