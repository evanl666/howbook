import * as React from "react";
import * as api from "../lib/api";
import * as router from "../lib/router";
import * as toastLib from "../lib/toast";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";

type Grade = "again" | "good" | "easy";

const GRADES: { grade: Grade; label: string; hint: string; key: string }[] = [
  { grade: "again", label: "Again", hint: "in 10 min", key: "1" },
  { grade: "good", label: "Got it", hint: "later", key: "2" },
  { grade: "easy", label: "Easy", hint: "much later", key: "3" },
];

/** Cards made from notes, due now (or all of them, to practice ahead): recall, reveal, grade. */
export function ReviewPage() {
  const toast = toastLib.useToast();
  const [ahead, setAhead] = React.useState(false);
  const { data, error } = api.useFetch<{ cards: api.ReviewCard[]; upcoming: number }>(ahead ? "/api/review?all=1" : "/api/review");
  const [index, setIndex] = React.useState(0);
  const [shown, setShown] = React.useState(false);
  const [done, setDone] = React.useState(0);
  const cards = data?.cards ?? [];
  const card = cards[index];

  const grade = React.useCallback(
    async (g: Grade) => {
      if (!card) return;
      try {
        await api.patch(`/api/books/${card.bookId}/notes/${card.note.id}`, { grade: g });
        setDone((d) => d + 1);
        setShown(false);
        setIndex((i) => i + 1);
        api.libraryChanged();
      } catch (e) {
        toast((e as Error).message);
      }
    },
    [card, toast],
  );

  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea")) return;
      if (e.key === " " && !shown) {
        e.preventDefault();
        setShown(true);
      }
      const g = GRADES.find((x) => x.key === e.key);
      if (g && shown) void grade(g.grade);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [shown, grade]);

  if (error) return <div className="review"><div className="error-line">{error}</div></div>;
  if (!data) return <div className="review"><div className="spinner" /></div>;

  if (!card)
    return (
      <div className="review">
        <div className="review-empty">
          <Icon name="check" size={28} />
          <h1>{done ? `Done. ${done} card${done === 1 ? "" : "s"} reviewed.` : "Nothing to review now."}</h1>
          <p className="muted">
            {done
              ? "Each one comes back just before you would forget it."
              : data.upcoming
                ? `${data.upcoming} card${data.upcoming === 1 ? " comes" : "s come"} back later, just before you would forget.`
                : "Select something in a book and press Card. It shows up here, then comes back less and less often."}
          </p>
          <div className="row" style={{ justifyContent: "center", gap: 8 }}>
            {!ahead && !done && data.upcoming > 0 && (
              <button
                className="primary"
                onClick={() => {
                  setIndex(0);
                  setAhead(true);
                }}
              >
                Practice anyway
              </button>
            )}
            <button className="secondary" onClick={() => router.navigate("/")}>
              Back to the library
            </button>
          </div>
        </div>
      </div>
    );

  const prompt = card.note.front || card.note.text.trim() || card.note.anchor.quote || card.chapterTitle;
  const asked = Boolean(card.note.front || card.note.text.trim());
  return (
    <div className="review">
      <div className="row small muted">
        <span>
          {index + 1} of {cards.length}
        </span>
        <span className="spacer" />
        <a {...router.linkProps(`/book/${card.bookId}`)} className="muted">
          {card.bookTitle}
        </a>
      </div>
      <div className="progress-bar">
        <div style={{ width: `${(index / cards.length) * 100}%` }} />
      </div>
      <div className="flash-card card">
        <div className="small muted">{card.chapterTitle}</div>
        <div className="front">{prompt}</div>
        {asked && !shown && <div className="small muted">Say the answer in your own words before you look.</div>}
        {shown ? (
          <div className="context">
            {card.note.back && <div className="back">{card.note.back}</div>}
            {asked && card.note.anchor.quote && <blockquote>{card.note.anchor.quote}</blockquote>}
            {card.context && card.context !== card.note.anchor.quote && <Markdown md={card.context} />}
            <a {...router.linkProps(`/book/${card.bookId}`)} className="small">
              Open in the book
            </a>
          </div>
        ) : (
          <button className="primary" onClick={() => setShown(true)}>
            Show answer <kbd>space</kbd>
          </button>
        )}
      </div>
      {shown && (
        <div className="grades">
          {GRADES.map((g) => (
            <button key={g.grade} className={g.grade === "again" ? "secondary" : g.grade === "good" ? "primary" : "secondary"} onClick={() => void grade(g.grade)}>
              {g.label}
              <span className="small muted">
                {g.hint} · {g.key}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
