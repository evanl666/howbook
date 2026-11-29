import * as React from "react";
import * as ReactDOM from "react-dom/client";
import * as api from "./lib/api";
import * as router from "./lib/router";
import * as toastLib from "./lib/toast";
import { Icon } from "./components/Icon";
import { Home } from "./pages/Home";
import { FlowPage } from "./pages/FlowPage";
import { BookPage } from "./pages/BookPage";
import { ReviewPage } from "./pages/ReviewPage";
import "./styles.css";

/** How long a toast stays up. */
const TOAST_MS = 3200;

interface BookRow {
  id: string;
  title: string;
  status: string;
  chapterCount: number;
  updatedAt: string;
}

interface Hit {
  bookId: string;
  bookTitle: string;
  chapterId?: string;
  blockId?: string;
  kind: "book" | "text" | "note" | "question";
  snippet: string;
}

/** Wait after the last keystroke before searching, so typing stays smooth. */
const SEARCH_DEBOUNCE_MS = 180;
const HIT_ICON: Record<Hit["kind"], string> = { book: "book", text: "file", note: "sticky", question: "message" };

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

function Snippet({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.trim().toLowerCase());
  if (i < 0 || !q.trim()) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.trim().length)}</mark>
      {text.slice(i + q.trim().length)}
    </>
  );
}

function statusDot(status: string): string {
  if (status === "ready") return "done";
  if (status === "error") return "failed";
  return "working";
}

function Sidebar({ path }: { path: string }) {
  const version = api.useLibraryVersion();
  const flows = api.useFetch<{ flows: api.FlowSummary[] }>("/api/flows", [version, path]);
  const books = api.useFetch<{ books: BookRow[] }>("/api/books", [version, path]);
  const review = api.useFetch<{ cards: api.ReviewCard[] }>("/api/review", [version, path]);
  const due = review.data?.cards.length ?? 0;
  const [q, setQ] = React.useState("");
  const hits = useSearch(q);
  const items = [
    ...(books.data?.books ?? []).map((b) => ({ id: b.id, title: b.title, status: b.status, at: b.updatedAt, href: `/book/${b.id}`, icon: "book" })),
    ...(flows.data?.flows ?? []).map((f) => ({ id: f.id, title: f.title, status: f.status, at: f.updatedAt, href: `/flow/${f.id}`, icon: "workflow" })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const loaded = books.data && flows.data;
  // Lists refresh while something is still being made, so its dot turns green on its own.
  const anyWorking = [...(flows.data?.flows ?? []), ...(books.data?.books ?? [])].some((x) => x.status !== "ready" && x.status !== "error");
  React.useEffect(() => {
    if (!anyWorking) return;
    const timer = setInterval(() => api.libraryChanged(), 4000);
    return () => clearInterval(timer);
  }, [anyWorking]);
  return (
    <nav className="sidebar" aria-label="Library">
      <a className="brand" {...router.linkProps("/")}>
        <span className="logo">
          <Icon name="book" />
        </span>
        HowBook
      </a>
      <button className="secondary side-new" onClick={() => router.navigate("/")}>
        <Icon name="plus" />
        New
      </button>
      <div className="list" style={{ marginTop: 10 }}>
        <a className={`item${path === "/review" ? " selected" : ""}`} {...router.linkProps("/review")} style={{ textDecoration: "none" }}>
          <Icon name="cards" />
          <span className="label">Review</span>
          {due > 0 && <span className="badge">{due}</span>}
        </a>
      </div>
      <div className="side-search">
        <Icon name="search" size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")} placeholder="Search your library" aria-label="Search your library" />
        {q && (
          <button className="icon" onClick={() => setQ("")} aria-label="Clear search">
            <Icon name="x" size={13} />
          </button>
        )}
      </div>
      {hits ? (
        <div className="list hits">
          {hits.length === 0 && <div className="empty-side">Nothing matches “{q}”.</div>}
          {hits.map((h, i) => (
            <a
              key={i}
              className="item hit"
              {...router.linkProps(`/book/${h.bookId}${h.blockId ? `?at=${h.blockId}` : h.chapterId ? `?ch=${h.chapterId}` : ""}`)}
              style={{ textDecoration: "none" }}
            >
              <Icon name={HIT_ICON[h.kind]} size={13} />
              <span className="hit-body">
                <span className="hit-book">{h.bookTitle}</span>
                {h.kind !== "book" && (
                  <span className="hit-snip">
                    <Snippet text={h.snippet} q={q} />
                  </span>
                )}
              </span>
            </a>
          ))}
        </div>
      ) : (
        <>
          <div className="group">Library</div>
          <div className="list">
            {loaded && items.length === 0 && <div className="empty-side">What you learn shows up here, with your notes.</div>}
            {items.map((x) => (
              <a key={x.id} className={`item${path === x.href ? " selected" : ""}`} {...router.linkProps(x.href)} style={{ textDecoration: "none" }}>
                <span className={`dot ${statusDot(x.status)}`} />
                <span className="label">{x.title}</span>
              </a>
            ))}
          </div>
        </>
      )}
    </nav>
  );
}

function App() {
  const path = router.usePath();
  const [toast, setToast] = React.useState("");
  const show = React.useCallback((text: string) => setToast(text), []);
  React.useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  let page: React.ReactNode;
  const m = /^\/(flow|book)\/([\w-]+)/.exec(path);
  if (m?.[1] === "flow") page = <FlowPage key={m[2]} id={m[2]!} />;
  else if (m?.[1] === "book") page = <BookPage key={m[2]} id={m[2]!} />;
  else if (path === "/review") page = <ReviewPage />;
  else page = <Home />;

  return (
    <toastLib.ToastContext.Provider value={show}>
      <div className={m?.[1] === "book" ? "app reading" : "app"}>
        {m?.[1] !== "book" && <Sidebar path={path} />}
        <main className="main" id="main">
          {page}
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </toastLib.ToastContext.Provider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
