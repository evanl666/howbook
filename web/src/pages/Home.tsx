import * as React from "react";
import * as look from "../../../src/shared/look";
import type * as schema from "../../../src/shared/schema";
import * as api from "../lib/api";
import * as router from "../lib/router";
import * as toastLib from "../lib/toast";
import { Icon } from "../components/Icon";
import * as library from "../components/Library";

/** What the box is about besides the typed text. */
type Attachment =
  | { kind: "session"; session: schema.SessionListItem }
  | { kind: "repo"; path: string }
  | { kind: "trace"; name: string; text: string }
  | { kind: "pdf"; name: string; data: string }
  | { kind: "shared"; name: string; html: string };

type Kind = "session" | "repo" | "trace" | "pdf" | "shared" | "shareLink" | "mermaid" | "material" | "github" | "link" | "folder" | "sessionFile" | "question";

/** Text this long reads as material to learn from, not a question. */
const LONG_TEXT_CHARS = 600;
/** Recent sessions shown on the home page; the picker has the rest. */
const RECENT_SESSIONS = 3;
/** Below this width there is no sidebar, so the home page shows the library itself (matches styles.css). */
const NARROW = "(max-width: 860px)";
const MERMAID_START = /^\s*(sequenceDiagram|flowchart\s|graph\s)/;
const GITHUB_REPO = /^(https?:\/\/)?(www\.)?github\.com\/[\w.-]+\/[\w.-]+(\.git)?(\/tree\/[^/\s]+)?\/?$/i;
const LINK = /^https?:\/\/\S+$/i;
/** A HowBook share link (the viewer with `#gist=owner/id`) or the gist page itself. */
const SHARE_LINK = /^\S*#gist=[\w-]+\/[0-9a-f]{8,}\s*$|^https?:\/\/gist\.github\.com\/[\w-]+\/[0-9a-f]{8,}\/?\s*$/i;
const HTML_FILE = /\.html?$/i;
const LOCAL_PATH = /^(~|\/)[^\n]*$/;
/** Text files dropped on the box are read in as material, like pasted text. */
const TEXT_FILE = /\.(md|markdown|txt|rst|adoc)$/i;

const AGENT_FILTERS: { id: "all" | schema.AgentKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "claude", label: look.AGENT_LABEL.claude },
  { id: "codex", label: look.AGENT_LABEL.codex },
  { id: "copilot", label: look.AGENT_LABEL.copilot },
];

/** "3h ago", "Tue", "Nov 2": short enough for a list row. */
export function when(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)}h ago`;
  const d = new Date(t);
  if (mins < 6 * 24 * 60) return d.toLocaleDateString(undefined, { weekday: "short" });
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function folderName(cwd: string): string {
  return cwd.split("/").filter(Boolean).pop() ?? cwd;
}

/** What the box will make from its text alone, so the reader never has to pick a mode. */
export function detect(text: string): Kind {
  const t = text.trim();
  if (MERMAID_START.test(t)) return "mermaid";
  if (SHARE_LINK.test(t)) return "shareLink";
  if (GITHUB_REPO.test(t)) return "github";
  if (LINK.test(t)) return "link";
  if (LOCAL_PATH.test(t)) return /\.jsonl$/i.test(t) ? "sessionFile" : "folder";
  if (t.length >= LONG_TEXT_CHARS) return "material";
  return "question";
}

/** What each kind of input becomes, in one line under the box. */
const HINT: Record<Kind, string> = {
  session: "Walks through what the agent did, step by step, each claim linked to the session.",
  sessionFile: "An agent session log: walks through what the agent did.",
  repo: "Reads the code, its git history, and agent sessions recorded there.",
  folder: "A folder: reads the code, its git history, and agent sessions recorded there.",
  github: "A GitHub repo: clones it, then explains how it works.",
  link: "A link: reads the article or PDF, then explains it with diagrams.",
  pdf: "Reads the PDF, then explains it with diagrams.",
  shared: "A shared book: adds your own copy to the Library, to edit and ask.",
  shareLink: "A shared book link: adds your own copy to the Library, to edit and ask.",
  trace: "Replays the real request. No model needed.",
  mermaid: "Mermaid diagram: plays right away. No model needed.",
  material: "Your text: explained with diagrams. ⌘↩ to send.",
  question: "",
};

/** One click shows what the box takes: each fills it with a real example. */
const WAYS: { label: string; icon: string; fill?: string; action?: "session" | "file" }[] = [
  { label: "How an agent built it", icon: "terminal", action: "session" },
  { label: "Ask a question", icon: "message", fill: "How does Claude Code decide which tool to call next?" },
  { label: "A GitHub repo", icon: "code", fill: "https://github.com/karpathy/nanoGPT" },
  { label: "An article link", icon: "link", fill: "https://www.anthropic.com/engineering/building-effective-agents" },
  { label: "A PDF or notes", icon: "file", action: "file" },
];

function base64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = "";
  // Chunks keep String.fromCharCode under the engine's argument limit.
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(out);
}

/** One coding-agent session as a row: who, what, where, when. */
export function SessionRow({ s, onPick, action }: { s: schema.SessionListItem; onPick: () => void; action?: string }) {
  return (
    <button className="session-row" onClick={onPick} title={s.cwd}>
      <span className={`agent-badge ${s.agent}`}>
        <Icon name="terminal" size={13} />
        {look.AGENT_LABEL[s.agent]}
      </span>
      <span className="st">{s.title}</span>
      <span className="sm">
        {folderName(s.cwd)} · {s.steps}
        {s.more ? "+" : ""} steps · {when(s.updatedAt)}
      </span>
      {action && <span className="go">{action}</span>}
    </button>
  );
}

function SessionPicker({ onPick, onClose }: { onPick: (s: schema.SessionListItem) => void; onClose: () => void }) {
  const list = api.useFetch<{ sessions: schema.SessionListItem[] }>("/api/sessions");
  const [agent, setAgent] = React.useState<"all" | schema.AgentKind>("all");
  const [q, setQ] = React.useState("");
  const all = list.data?.sessions ?? [];
  const shown = all.filter((s) => (agent === "all" || s.agent === agent) && `${s.title} ${s.cwd}`.toLowerCase().includes(q.toLowerCase()));
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="picker" role="dialog" aria-label="Pick an agent session" onClick={(e) => e.stopPropagation()}>
        <div className="picker-head">
          <b>Learn from an agent session</b>
          <span className="small muted">Sessions Claude Code, Codex and GitHub Copilot CLI saved on this computer.</span>
          <button className="icon modal-x" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="picker-tools">
          <div className="switch small">
            {AGENT_FILTERS.map((f) => (
              <button key={f.id} className={agent === f.id ? "on" : ""} onClick={() => setAgent(f.id)}>
                {f.label}
                {f.id !== "all" && <span className="muted"> {all.filter((s) => s.agent === f.id).length}</span>}
              </button>
            ))}
          </div>
          <input className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by task or folder" autoFocus aria-label="Filter sessions" />
        </div>
        <div className="picker-list">
          {list.error && <div className="error-line">{list.error}</div>}
          {!list.data && !list.error && (
            <div className="row muted small" style={{ padding: 16 }}>
              <span className="spinner" style={{ width: 14, height: 14 }} />
              Looking for sessions…
            </div>
          )}
          {list.data && shown.length === 0 && (
            <div className="empty-side" style={{ padding: 16 }}>
              {all.length ? "Nothing matches." : "No sessions found. Run Claude Code, Codex or Copilot CLI in a project, then come back."}
            </div>
          )}
          {shown.map((s) => (
            <SessionRow key={s.file} s={s} onPick={() => onPick(s)} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** "Claude Code (signed-in CLI)" → "Claude Code": the picker stays narrow and the full label is its tooltip. */
function shortLabel(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, "");
}

/** Whether the window is narrower than `query` allows, following resizes. */
function useMedia(query: string): boolean {
  return React.useSyncExternalStore(
    (l) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", l);
      return () => m.removeEventListener("change", l);
    },
    () => window.matchMedia(query).matches,
  );
}

/** The home page: one box for anything you want to understand, then your recent agent sessions (and, on a phone, your library). */
export function Home() {
  const toast = toastLib.useToast();
  const [text, setText] = React.useState("");
  const [attach, setAttach] = React.useState<Attachment | null>(null);
  const [picking, setPicking] = React.useState(false);
  const [over, setOver] = React.useState(false);
  const [level, setLevel] = React.useState("intermediate");
  const [language, setLanguage] = React.useState("auto");
  const [web, setWeb] = React.useState(true);
  const [provider, setProvider] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState("");
  const providers = api.useFetch<{ providers: api.ProviderStatus[] }>("/api/providers");
  const narrow = useMedia(NARROW);
  const recent = api.useFetch<{ sessions: schema.SessionListItem[] }>("/api/sessions");
  const fileRef = React.useRef<HTMLInputElement>(null);
  const areaRef = React.useRef<HTMLTextAreaElement>(null);

  const usable = providers.data?.providers.filter((p) => p.ok) ?? [];
  const kind: Kind = attach?.kind ?? detect(text);
  const needsModel = kind !== "trace" && kind !== "mermaid" && kind !== "shared" && kind !== "shareLink";
  const providerOk = !needsModel || usable.length > 0;
  const canSend = !sending && providerOk && (attach ? attach.kind !== "repo" || attach.path.trim().length > 0 : text.trim().length > 0);

  React.useEffect(() => {
    areaRef.current?.focus();
  }, [attach?.kind]);

  const pickSession = (s: schema.SessionListItem) => {
    setAttach({ kind: "session", session: s });
    setPicking(false);
    areaRef.current?.focus();
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") setAttach({ kind: "pdf", name: file.name, data: base64(await file.arrayBuffer()) });
    else if (HTML_FILE.test(file.name) || file.type === "text/html") {
      const html = await file.text();
      if (html.includes("howbook-data")) setAttach({ kind: "shared", name: file.name, html });
      else toast("That HTML file isn't a shared HowBook.");
    }
    else if (TEXT_FILE.test(file.name)) setText(await file.text());
    else setAttach({ kind: "trace", name: file.name, text: await file.text() });
    areaRef.current?.focus();
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError("");
    if (attach?.kind === "shared" || kind === "shareLink") {
      try {
        const { book } = await api.post<{ book: { id: string } }>("/api/import", attach?.kind === "shared" ? { html: attach.html } : { link: text.trim() });
        api.libraryChanged();
        toast("Added to your Library");
        router.navigate(`/book/${book.id}`);
      } catch (e) {
        setError((e as Error).message);
        setSending(false);
      }
      return;
    }
    const common = { level, language, provider: provider || undefined };
    const body =
      attach?.kind === "session"
        ? { mode: "session", sessionFile: attach.session.file, sessionAgent: attach.session.agent, prompt: text, ...common }
        : attach?.kind === "repo"
          ? { mode: "repo", repoRoot: attach.path.trim(), prompt: text, ...common }
          : attach?.kind === "trace"
            ? { mode: "diagram", diagram: { format: "trace", text: attach.text }, prompt: text, language }
            : attach?.kind === "pdf"
              ? { mode: "text", pdf: { name: attach.name, data: attach.data }, prompt: text, web, ...common }
              : kind === "mermaid"
                ? { mode: "diagram", diagram: { format: "mermaid", text }, language }
                : kind === "github" || kind === "folder"
                  ? { mode: "repo", repoRoot: text.trim(), ...common }
                  : kind === "sessionFile"
                    ? { mode: "session", sessionFile: text.trim(), ...common }
                    : kind === "link"
                      ? { mode: "text", url: text.trim(), web, ...common }
                      : kind === "material"
                        ? { mode: "text", material: text, web, ...common }
                        : { mode: "topic", prompt: text, web, ...common };
    try {
      const { book } = await api.post<{ book: { id: string } }>("/api/books", body);
      api.libraryChanged();
      router.navigate(`/book/${book.id}`);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    if (kind === "mermaid" || kind === "material") {
      if (!(e.metaKey || e.ctrlKey)) return;
    }
    e.preventDefault();
    void send();
  };

  const placeholder =
    attach?.kind === "session"
      ? "Anything to focus on? e.g. why it wrote the tests first (optional)"
      : attach?.kind === "repo"
        ? "What should it explain? e.g. how a request goes from route to database (optional)"
        : attach?.kind === "shared"
          ? "Press Enter to add it to your Library."
          : attach?.kind === "pdf"
            ? "What do you want from it? (optional)"
            : attach?.kind === "trace"
              ? "What was this request? (optional)"
              : "Ask how something works, or paste a GitHub repo, a link, notes or a Mermaid diagram.";
  const hint = HINT[kind];
  const sessions = recent.data?.sessions.slice(0, RECENT_SESSIONS) ?? [];

  return (
    <div className="home">
      <h1>See how it was built.</h1>
      <p className="lede">Pick a Claude Code, Codex or Copilot session and watch what the agent did, step by step. Or ask anything, give a repo or an article. You get a diagram you can play, then a book you can question line by line.</p>

      <div
        className={`composer${over ? " over" : ""}`}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void readFile(e.dataTransfer.files[0]);
        }}
      >
        {attach && (
          <div className="attached">
            {attach.kind === "session" ? (
              <>
                <span className={`agent-badge ${attach.session.agent}`}>
                  <Icon name="terminal" size={13} />
                  {look.AGENT_LABEL[attach.session.agent]}
                </span>
                <span className="at">{attach.session.title}</span>
                <span className="small muted">
                  {folderName(attach.session.cwd)} · {attach.session.steps} steps
                </span>
              </>
            ) : attach.kind === "repo" ? (
              <>
                <Icon name="folder" size={14} className="muted" />
                <input
                  className="at-input"
                  value={attach.path}
                  onChange={(e) => setAttach({ kind: "repo", path: e.target.value })}
                  placeholder="/path/to/a/repository on this computer"
                  spellCheck={false}
                  autoFocus
                  aria-label="Repository folder"
                />
              </>
            ) : (
              <>
                <Icon name={attach.kind === "pdf" ? "file" : attach.kind === "shared" ? "book" : "clock"} size={14} className="muted" />
                <span className="at">{attach.name}</span>
                <span className="small muted">{attach.kind === "pdf" ? "PDF" : attach.kind === "shared" ? "shared HowBook" : "trace · stays on your computer"}</span>
              </>
            )}
            <button className="icon" onClick={() => setAttach(null)} aria-label="Remove" title="Remove">
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
        <textarea
          ref={areaRef}
          className={kind === "mermaid" ? "code" : ""}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder={placeholder}
          rows={kind === "mermaid" || kind === "material" ? 8 : 2}
          aria-label="What do you want to understand?"
        />
        <input ref={fileRef} type="file" accept=".pdf,.html,.htm,.har,.json,.md,.markdown,.txt,application/pdf,text/html,application/json,text/plain" hidden onChange={(e) => (void readFile(e.target.files?.[0]), (e.target.value = ""))} />
        <div className="bottom">
          <AttachMenu onSession={() => setPicking(true)} onRepo={() => setAttach({ kind: "repo", path: "" })} onFile={() => fileRef.current?.click()} />
          {needsModel && (
            <>
              <label className="opt">
                <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level">
                  <option value="beginner">New to this</option>
                  <option value="intermediate">Some background</option>
                  <option value="expert">Expert</option>
                </select>
              </label>
              <label className="opt">
                <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
                  <option value="auto">Language: as asked</option>
                  <option value="English">English</option>
                  <option value="Simplified Chinese">简体中文</option>
                  <option value="Japanese">日本語</option>
                  <option value="Spanish">Español</option>
                </select>
              </label>
              {(kind === "question" || kind === "material" || kind === "link" || kind === "pdf") && (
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
                      <option key={p.id} value={p.id} title={p.label}>
                        {shortLabel(p.label)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          <span className="spacer" />
          {hint && <span className="small muted hint">{hint}</span>}
          <button className="send" onClick={() => void send()} disabled={!canSend} aria-label="Make it" title="Make it (Enter)">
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
              No model found. Sign in to Claude Code, Codex or GitHub Copilot CLI, or set ANTHROPIC_API_KEY or OPENAI_API_KEY. Mermaid diagrams and traces work without one.
            </>
          )}
        </div>
      )}

      <div className="ways">
        {WAYS.map((w) => (
          <button
            key={w.label}
            onClick={() => {
              if (w.action === "session") setPicking(true);
              else if (w.action === "file") fileRef.current?.click();
              else {
                setAttach(null);
                setText(w.fill!);
                areaRef.current?.focus();
              }
            }}
          >
            <Icon name={w.icon} size={13} />
            {w.label}
          </button>
        ))}
      </div>

      {sessions.length > 0 && (
        <>
          <div className="section-title">
            <Icon name="terminal" size={13} />
            Learn how an agent built it
            <span className="spacer" />
            <button className="text small" onClick={() => setPicking(true)}>
              All sessions
            </button>
          </div>
          <div className="session-list">
            {sessions.map((s) => (
              <SessionRow key={s.file} s={s} onPick={() => pickSession(s)} action="Walk me through it" />
            ))}
          </div>
        </>
      )}

      {narrow && (
        <div className="home-library">
          <library.LibraryTree path="/" />
        </div>
      )}

      {picking && <SessionPicker onPick={pickSession} onClose={() => setPicking(false)} />}
    </div>
  );
}

function AttachMenu({ onSession, onRepo, onFile }: { onSession: () => void; onRepo: () => void; onFile: () => void }) {
  const [open, setOpen] = React.useState(false);
  const pick = (f: () => void) => () => (setOpen(false), f());
  return (
    <div className="menu-wrap">
      <button className="icon attach-btn" onClick={() => setOpen((x) => !x)} aria-expanded={open} aria-label="Add a source" title="Learn from a session, code or a trace">
        <Icon name="plus" />
      </button>
      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 29 }} onClick={() => setOpen(false)} />
          <div className="menu left">
            <button onClick={pick(onSession)}>
              <Icon name="terminal" />
              Agent session
              <span className="hint">Claude Code, Codex, Copilot</span>
            </button>
            <button onClick={pick(onRepo)}>
              <Icon name="folder" />
              Code folder
              <span className="hint">or paste a GitHub link</span>
            </button>
            <button onClick={pick(onFile)}>
              <Icon name="file" />
              File
              <span className="hint">PDF, notes, HAR or trace</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
