import * as React from "react";
import type * as schema from "../../../src/shared/schema";
import * as api from "../lib/api";
import * as router from "../lib/router";
import * as toastLib from "../lib/toast";
import { Icon } from "../components/Icon";
import { Markdown, MdContext } from "../components/Markdown";
import { ScenePlayer } from "../components/ScenePlayer";

const ORIGIN_LABEL: Record<schema.FlowOrigin, string> = {
  ai: "Made by AI",
  mermaid: "From Mermaid",
  har: "Replayed from a HAR trace",
  otel: "Replayed from a trace",
  json: "Imported",
};

/** Progress lines shown while working: enough to see it move, few enough to read. */
const FEED_LINES = 6;

/** Live "working for 0:42" counter, so a long wait never looks stuck. */
export function useElapsed(since: string | undefined, running: boolean): string {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!since) return "";
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function ProgressFeed({ lines, since, running }: { lines: { text: string }[]; since?: string; running: boolean }) {
  const elapsed = useElapsed(since, running);
  const shown = lines.map((l) => l.text).filter((t, i, all) => t !== all[i - 1]).slice(-FEED_LINES);
  return (
    <div className="working-box">
      <div className="spinner" />
      <div className="feed" aria-live="polite">
        {shown.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
      <div className="small">{elapsed}</div>
    </div>
  );
}

export function PageHead({ crumb, title, children }: { crumb: string; title: string; children?: React.ReactNode }) {
  const [scrolled, setScrolled] = React.useState(false);
  React.useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    const h = () => setScrolled(main.scrollTop > 4);
    main.addEventListener("scroll", h);
    return () => main.removeEventListener("scroll", h);
  }, []);
  return (
    <div className={`page-head${scrolled ? " scrolled" : ""}`}>
      <div className="crumb">
        <span>{crumb}</span>
        <Icon name="chevron" size={12} />
        <b>{title}</b>
      </div>
      <span className="spacer" />
      {children}
    </div>
  );
}

/** A menu behind a button; closes on any outside click. */
export function Menu({ label, icon, children, className }: { label?: string; icon: string; children: (close: () => void) => React.ReactNode; className?: string }) {
  const [open, setOpen] = React.useState(false);
  const close = () => setOpen(false);
  return (
    <div className="menu-wrap">
      <button className={label ? "text" : "icon"} onClick={() => setOpen((x) => !x)} aria-expanded={open} aria-label={label ?? "More"}>
        <Icon name={icon} />
        {label}
      </button>
      {open && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 29 }} onClick={close} />
          <div className={`menu ${className ?? ""}`}>{children(close)}</div>
        </>
      )}
    </div>
  );
}

export function SourceList({ sources }: { sources: schema.Source[] }) {
  if (!sources.length) return null;
  return (
    <div className="sources" id="sources">
      <b>Sources</b>
      <ol>
        {sources.map((s) => (
          <li key={s.id} id={`src-${s.id}`}>
            {s.url ? (
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.title}
              </a>
            ) : (
              s.title
            )}
            {s.publisher && <span> · {s.publisher}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One Flow: the stage up front, the intro above it, ways to change it below. */
export function FlowPage({ id }: { id: string }) {
  const toast = toastLib.useToast();
  const { doc: flow, error, set } = api.useLive<schema.Flow>("flow", id);
  const [instruction, setInstruction] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [leadOpen, setLeadOpen] = React.useState(false);
  const md = React.useMemo(() => ({ sources: flow?.sources ?? [], glossary: [] }), [flow?.sources]);

  const exportHtml = () => {
    window.location.href = `/api/flows/${id}/export`;
  };
  const run = async (path: string, body: unknown) => {
    setBusy(true);
    try {
      const res = await api.post<{ flow: schema.Flow }>(path, body);
      set(res.flow);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm("Delete this flow?")) return;
    await api.del(`/api/flows/${id}`);
    api.libraryChanged();
    router.navigate("/");
  };
  const again = async () => {
    if (!flow) return;
    try {
      const res = await api.post<{ flow: schema.Flow }>("/api/flows", { kind: "ai", text: flow.prompt, level: flow.level, language: flow.language });
      api.libraryChanged();
      router.navigate(`/flow/${res.flow.id}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (error) return <div className="flow-page"><div className="error-line" style={{ marginTop: 40 }}>{error}</div></div>;
  if (!flow) return <div className="flow-page"><div className="working-box"><div className="spinner" /></div></div>;

  const working = flow.status === "working";
  // The first paragraph sets the scene above the stage; the rest waits below it, so the diagram is on screen first.
  const [lead, ...more] = flow.intro.trim().split(/\n\s*\n/);
  const rest = more.join("\n\n");
  const lastLine = flow.progress[flow.progress.length - 1]?.text;
  return (
    <MdContext.Provider value={md}>
      <PageHead crumb="Flows" title={flow.title}>
        {flow.scene && (
          <button className="text" onClick={exportHtml} title="One HTML file that plays anywhere, no install">
            <Icon name="download" />
            HTML
          </button>
        )}
        <Menu icon="list">
          {(close) => (
            <>
              {flow.origin === "ai" && (
                <button onClick={() => (close(), void again())}>
                  <Icon name="retry" />
                  Make it again
                </button>
              )}
              <button className="danger" onClick={() => (close(), void remove())} style={{ color: "var(--red)" }}>
                <Icon name="trash" />
                Delete
              </button>
            </>
          )}
        </Menu>
      </PageHead>
      <div className="flow-page">
        <div className="row small muted" style={{ marginTop: 8 }}>
          <Icon name={flow.origin === "ai" ? "kind:model" : flow.origin === "mermaid" ? "code" : "clock"} size={13} />
          {ORIGIN_LABEL[flow.origin]}
          {flow.provider && <span>· {flow.provider}</span>}
          {flow.costUsd > 0 && <span>· ${flow.costUsd.toFixed(2)}</span>}
        </div>
        <h1 title={flow.prompt && flow.prompt !== flow.title ? `You asked: ${flow.prompt}` : undefined}>{flow.title}</h1>
        {lead && (
          <div className={`lead-wrap${leadOpen ? " open" : ""}`} onClick={() => setLeadOpen(true)}>
            <Markdown md={lead} className="flow-intro lead" />
          </div>
        )}

        {flow.status === "error" && (
          <div className="error-line" style={{ marginTop: 16 }}>
            <Icon name="x" />
            <span style={{ flex: 1 }}>{flow.error ?? "Something went wrong."}</span>
            {flow.origin === "ai" && !flow.scene && (
              <button className="secondary" onClick={() => void again()}>
                Try again
              </button>
            )}
          </div>
        )}

        {flow.scene ? (
          <>
            {working && (
              <div className="row small muted" style={{ marginTop: 12 }}>
                <span className="spinner" style={{ width: 14, height: 14 }} />
                {lastLine ?? "Working…"}
              </div>
            )}
            <ScenePlayer scene={flow.scene} autoPlay globalKeys hideTitle onToast={toast} share={[{ label: "Download HTML", icon: "download", run: exportHtml }]} />
            <div className="flow-tools">
              {flow.origin !== "ai" && (
                <button className="secondary" disabled={busy || working} onClick={() => void run(`/api/flows/${id}/narrate`, {})} title="Have AI explain each step: what it carries and why">
                  <Icon name="wand" />
                  Explain each step with AI
                </button>
              )}
              <form
                className="change-box"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!instruction.trim()) return;
                  void run(`/api/flows/${id}/edit`, { instruction }).then(() => setInstruction(""));
                }}
              >
                <Icon name="wand" className="muted" />
                <input value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Change it… e.g. add what happens when the token has expired" disabled={busy || working} aria-label="Change the diagram" />
                <button type="submit" className="send" disabled={!instruction.trim() || busy || working} style={{ width: 30, height: 30, minHeight: 30, padding: 0 }} aria-label="Apply">
                  {busy ? <span className="spinner" style={{ width: 12, height: 12, borderTopColor: "var(--bg)" }} /> : <Icon name="send" />}
                </button>
              </form>
            </div>
          </>
        ) : working ? (
          <ProgressFeed lines={flow.progress} since={flow.createdAt} running={working} />
        ) : null}
        {rest && (
          <div className="flow-about">
            <Markdown md={rest} className="flow-intro" />
          </div>
        )}
        <SourceList sources={flow.sources} />
      </div>
    </MdContext.Provider>
  );
}
