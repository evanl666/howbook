import * as React from "react";
import * as api from "../lib/api";
import * as router from "../lib/router";
import * as toastLib from "../lib/toast";
import { Icon } from "../components/Icon";

type Mode = "flow" | "book";
type FlowSource = "ai" | "mermaid" | "trace";
type BookSource = "topic" | "text" | "repo";

interface Example {
  name: string;
  kind: "flow" | "book";
  title: string;
  description: string;
}

const MERMAID_SAMPLE = `sequenceDiagram
  actor User
  participant App as Web app
  participant API
  participant DB as Database
  User->>App: Click "Sign in"
  App->>API: POST /login
  API->>DB: Find user by email
  DB-->>API: User row
  alt wrong password
    API-->>App: 401 Unauthorized
  else password ok
    API-->>App: 200 + session cookie
    App-->>User: Dashboard
  end`;

const FLOW_IDEAS = [
  "What happens when I type a URL and press Enter?",
  "How does HTTPS set up a secure connection?",
  "How does “Sign in with Google” work?",
  "How does ChatGPT stream an answer word by word?",
  "How does git push get my code to GitHub?",
];
const BOOK_IDEAS = ["How do AI coding agents use tools?", "How does a database index make queries fast?", "How does Kubernetes run my container?", "How does a CPU run a program?"];

const PLACEHOLDER: Record<string, string> = {
  ai: "How does… work? Ask about any process, protocol or system.",
  topic: "What do you want to understand? e.g. How do vector databases find similar text?",
  text: "Paste an article, notes, a spec or a design doc. HowBook will turn it into a book you can play through.",
};

/** The home page: one box to ask, plus examples and recent work. */
export function Home() {
  const toast = toastLib.useToast();
  const [mode, setMode] = React.useState<Mode>("flow");
  const [flowSource, setFlowSource] = React.useState<FlowSource>("ai");
  const [bookSource, setBookSource] = React.useState<BookSource>("topic");
  const [text, setText] = React.useState("");
  const [mermaid, setMermaid] = React.useState(MERMAID_SAMPLE);
  const [focus, setFocus] = React.useState("");
  const [repo, setRepo] = React.useState("");
  const [trace, setTrace] = React.useState<{ name: string; text: string } | null>(null);
  const [over, setOver] = React.useState(false);
  const [level, setLevel] = React.useState("intermediate");
  const [length, setLength] = React.useState("standard");
  const [language, setLanguage] = React.useState("auto");
  const [web, setWeb] = React.useState(true);
  const [provider, setProvider] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState("");
  const providers = api.useFetch<{ providers: api.ProviderStatus[] }>("/api/providers");
  const examples = api.useFetch<{ examples: Example[] }>("/api/examples");
  const fileRef = React.useRef<HTMLInputElement>(null);
  const areaRef = React.useRef<HTMLTextAreaElement>(null);

  const usable = providers.data?.providers.filter((p) => p.ok) ?? [];
  const needsModel = !(mode === "flow" && flowSource !== "ai");
  const source = mode === "flow" ? flowSource : bookSource;

  React.useEffect(() => {
    areaRef.current?.focus();
  }, [mode, source]);

  const canSend =
    !sending &&
    (mode === "flow"
      ? flowSource === "ai"
        ? text.trim().length > 0
        : flowSource === "mermaid"
          ? mermaid.trim().length > 0
          : trace !== null
      : bookSource === "repo"
        ? repo.trim().length > 0
        : text.trim().length > 0);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError("");
    const common = { level, language, provider: provider || undefined };
    try {
      if (mode === "flow") {
        const body =
          flowSource === "ai"
            ? { kind: "ai", text, web, ...common }
            : flowSource === "mermaid"
              ? { kind: "mermaid", text: mermaid }
              : { kind: "trace", text: trace!.text };
        const { flow } = await api.post<{ flow: { id: string } }>("/api/flows", body);
        api.libraryChanged();
        router.navigate(`/flow/${flow.id}`);
      } else {
        const body =
          bookSource === "topic"
            ? { mode: "topic", prompt: text, web, length, ...common }
            : bookSource === "text"
              ? { mode: "text", prompt: focus, material: text, web, length, ...common }
              : { mode: "repo", prompt: focus, repoRoot: repo.trim(), web: false, length, ...common };
        const { book } = await api.post<{ book: { id: string } }>("/api/books", body);
        api.libraryChanged();
        router.navigate(`/book/${book.id}`);
      }
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };

  const readTrace = async (file: File | undefined) => {
    if (!file) return;
    setTrace({ name: file.name, text: await file.text() });
  };

  const openExample = async (ex: Example) => {
    try {
      const res = await api.post<{ kind: "flow" | "book"; id: string }>(`/api/examples/${encodeURIComponent(ex.name)}`);
      api.libraryChanged();
      router.navigate(`/${res.kind}/${res.id}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey || (!e.shiftKey && mode === "flow" && flowSource === "ai") || (!e.shiftKey && mode === "book" && bookSource === "topic"))) {
      e.preventDefault();
      void send();
    }
  };

  const ideas = mode === "flow" ? FLOW_IDEAS : BOOK_IDEAS;
  const showIdeas = (mode === "flow" && flowSource === "ai") || (mode === "book" && bookSource === "topic");
  const providerOk = !needsModel || usable.length > 0;

  return (
    <div className="home">
      <h1>See how it works.</h1>
      <p className="lede">Ask about anything. Get diagrams you can play step by step, and a book you can question line by line.</p>

      <div className="composer">
        <div className="top">
          <div className="switch" role="tablist">
            <button className={mode === "flow" ? "on" : ""} onClick={() => setMode("flow")} role="tab" aria-selected={mode === "flow"}>
              <Icon name="workflow" size={14} />
              Flow
            </button>
            <button className={mode === "book" ? "on" : ""} onClick={() => setMode("book")} role="tab" aria-selected={mode === "book"}>
              <Icon name="book" size={14} />
              Book
            </button>
          </div>
          <span className="small muted">{mode === "flow" ? "One playable diagram, in a minute or two." : "Chapters with diagrams, notes and questions, in a few minutes."}</span>
          <span className="spacer" />
          <div className="switch small">
            {mode === "flow" ? (
              <>
                <button className={flowSource === "ai" ? "on" : ""} onClick={() => setFlowSource("ai")}>
                  Ask
                </button>
                <button className={flowSource === "mermaid" ? "on" : ""} onClick={() => setFlowSource("mermaid")}>
                  Mermaid
                </button>
                <button className={flowSource === "trace" ? "on" : ""} onClick={() => setFlowSource("trace")}>
                  Trace
                </button>
              </>
            ) : (
              <>
                <button className={bookSource === "topic" ? "on" : ""} onClick={() => setBookSource("topic")}>
                  Topic
                </button>
                <button className={bookSource === "text" ? "on" : ""} onClick={() => setBookSource("text")}>
                  My text
                </button>
                <button className={bookSource === "repo" ? "on" : ""} onClick={() => setBookSource("repo")}>
                  Code repo
                </button>
              </>
            )}
          </div>
        </div>

        {mode === "flow" && flowSource === "mermaid" ? (
          <textarea ref={areaRef} className="code" value={mermaid} onChange={(e) => setMermaid(e.target.value)} onKeyDown={onKey} spellCheck={false} aria-label="Mermaid diagram" rows={12} />
        ) : mode === "flow" && flowSource === "trace" ? (
          <div
            className={`drop${over ? " over" : ""}`}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void readTrace(e.dataTransfer.files[0]);
            }}
            onClick={() => fileRef.current?.click()}
            role="button"
            tabIndex={0}
          >
            <input ref={fileRef} type="file" accept=".har,.json,application/json" hidden onChange={(e) => void readTrace(e.target.files?.[0])} />
            <Icon name="upload" size={20} />
            <div style={{ marginTop: 6 }}>{trace ? <b style={{ color: "var(--text)" }}>{trace.name}</b> : "Drop a HAR file or an OpenTelemetry / Jaeger trace (JSON)"}</div>
            <div className="small" style={{ marginTop: 2 }}>
              {trace ? "Ready to replay. It stays on your computer." : "Save one from your browser's Network tab (Export HAR), or from Jaeger, Tempo or any OTLP exporter."}
            </div>
          </div>
        ) : mode === "book" && bookSource === "repo" ? (
          <div style={{ padding: "12px 16px 4px", display: "grid", gap: 8 }}>
            <input ref={areaRef as unknown as React.Ref<HTMLInputElement>} className="field" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="/path/to/a/repository on this computer" spellCheck={false} onKeyDown={onKey} />
            <input className="field" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="What should it explain? e.g. How a request is handled, from route to database (optional)" onKeyDown={onKey} />
            <div className="small muted">Reads the code, its git history, and any Claude Code or Codex sessions recorded for it. Nothing leaves your computer except what the model reads.</div>
          </div>
        ) : (
          <>
            <textarea
              ref={areaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              placeholder={PLACEHOLDER[mode === "flow" ? "ai" : bookSource]}
              rows={mode === "book" && bookSource === "text" ? 8 : 2}
              aria-label="Your question"
            />
            {mode === "book" && bookSource === "text" && (
              <div style={{ padding: "0 16px 4px" }}>
                <input className="field" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="What should the book focus on? (optional)" />
              </div>
            )}
          </>
        )}

        <div className="bottom">
          {needsModel && (
            <>
              <label className="opt">
                <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level">
                  <option value="beginner">New to this</option>
                  <option value="intermediate">Some background</option>
                  <option value="expert">Expert</option>
                </select>
              </label>
              {mode === "book" && (
                <label className="opt">
                  <select value={length} onChange={(e) => setLength(e.target.value)} aria-label="Length">
                    <option value="short">Short · 3 chapters</option>
                    <option value="standard">Standard · 5–6 chapters</option>
                    <option value="deep">Deep · 8–10 chapters</option>
                  </select>
                </label>
              )}
              <label className="opt">
                <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
                  <option value="auto">Language: as asked</option>
                  <option value="English">English</option>
                  <option value="Simplified Chinese">简体中文</option>
                  <option value="Japanese">日本語</option>
                  <option value="Spanish">Español</option>
                </select>
              </label>
              {!(mode === "book" && bookSource === "repo") && (
                <label className="opt" title="Let the model search the web and cite what it finds">
                  <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />
                  <Icon name="globe" size={13} />
                  Web
                </label>
              )}
              {usable.length > 1 && (
                <label className="opt">
                  <select value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Model">
                    <option value="">Model: auto</option>
                    {usable.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {!needsModel && <span className="small muted">No model needed: this runs on your computer.</span>}
          <span className="spacer" />
          <button className="send" onClick={() => void send()} disabled={!canSend || !providerOk} aria-label="Make it" title="Make it (Enter)">
            {sending ? <span className="spinner" style={{ borderTopColor: "var(--bg)", width: 14, height: 14 }} /> : <Icon name="send" />}
          </button>
        </div>
      </div>

      {error && (
        <div className="error-line" style={{ marginTop: 12 }}>
          <Icon name="x" />
          {error}
        </div>
      )}
      {needsModel && providers.data && (
        <div className={`provider-line${usable.length ? "" : " bad"}`}>
          {usable.length ? (
            <>
              <span className="dot done" />
              Using {usable.find((p) => p.id === provider)?.label ?? usable[0]!.label}
            </>
          ) : (
            <>
              <span className="dot failed" />
              No model found. Install and sign in to Claude Code or Codex, or set ANTHROPIC_API_KEY or OPENAI_API_KEY. Mermaid, traces and the examples work without one.
            </>
          )}
        </div>
      )}

      {showIdeas && (
        <div className="examples">
          {ideas.map((q) => (
            <button key={q} onClick={() => (setText(q), areaRef.current?.focus())}>
              {q}
            </button>
          ))}
        </div>
      )}

      {(examples.data?.examples.length ?? 0) > 0 && (
        <>
          <div className="section-title">
            <Icon name="kind:model" size={14} />
            Try one now, no model needed
          </div>
          <div className="tiles">
            {examples.data!.examples.map((ex) => (
              <button key={ex.name} className="tile" onClick={() => void openExample(ex)}>
                <span className="row small muted">
                  <Icon name={ex.kind === "flow" ? "workflow" : "book"} size={13} />
                  {ex.kind === "flow" ? "Flow" : "Book"}
                </span>
                <span className="t">{ex.title}</span>
                <span className="d">{ex.description}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
