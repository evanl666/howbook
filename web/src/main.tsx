import * as React from "react";
import * as ReactDOM from "react-dom/client";
import * as api from "./lib/api";
import * as router from "./lib/router";
import * as toastLib from "./lib/toast";
import { Icon } from "./components/Icon";
import * as library from "./components/Library";
import { Home } from "./pages/Home";
import { FlowPage } from "./pages/FlowPage";
import { BookPage } from "./pages/BookPage";
import { ReviewPage } from "./pages/ReviewPage";
import "./styles.css";

/** How long a toast stays up. */
const TOAST_MS = 3200;
/** A toast with Undo stays longer: time to read what happened and reach the button. */
const ACTION_TOAST_MS = 7000;

function Sidebar({ path }: { path: string }) {
  const version = api.useLibraryVersion();
  const review = api.useFetch<{ cards: api.ReviewCard[] }>("/api/review", [version, path]);
  const due = review.data?.cards.length ?? 0;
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
      <library.LibraryTree path={path} />
    </nav>
  );
}

interface Toast {
  text: string;
  action?: toastLib.ToastAction;
  /** Tells two toasts with the same text apart, so the timer restarts. */
  n: number;
}

function App() {
  const path = router.usePath();
  const [toast, setToast] = React.useState<Toast | null>(null);
  const show = React.useCallback<toastLib.Show>((text, action) => setToast((t) => ({ text, action, n: (t?.n ?? 0) + 1 })), []);
  React.useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.action ? ACTION_TOAST_MS : TOAST_MS);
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
      <library.LibraryActions>
        <div className={m?.[1] === "book" ? "app reading" : "app"}>
          {m?.[1] !== "book" && <Sidebar path={path} />}
          <main className="main" id="main">
            {page}
          </main>
        </div>
      </library.LibraryActions>
      {toast && (
        <div key={toast.n} className={`toast${toast.action ? " with-action" : ""}`} role="status">
          <span className="t-text">{toast.text}</span>
          {toast.action && (
            <button
              className="text"
              onClick={() => {
                setToast(null);
                toast.action!.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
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
