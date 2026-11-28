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
      <div className="group">Books</div>
      <div className="list">
        {books.data?.books.length === 0 && <div className="empty-side">Books you make show up here.</div>}
        {books.data?.books.map((b) => (
          <a key={b.id} className={`item${path === `/book/${b.id}` ? " selected" : ""}`} {...router.linkProps(`/book/${b.id}`)} style={{ textDecoration: "none" }}>
            <span className={`dot ${statusDot(b.status)}`} />
            <span className="label">{b.title}</span>
          </a>
        ))}
      </div>
      <div className="group">Flows</div>
      <div className="list">
        {flows.data?.flows.length === 0 && <div className="empty-side">Single diagrams show up here.</div>}
        {flows.data?.flows.map((f) => (
          <a key={f.id} className={`item${path === `/flow/${f.id}` ? " selected" : ""}`} {...router.linkProps(`/flow/${f.id}`)} style={{ textDecoration: "none" }}>
            <span className={`dot ${statusDot(f.status)}`} />
            <span className="label">{f.title}</span>
          </a>
        ))}
      </div>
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
