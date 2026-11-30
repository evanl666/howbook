/**
 * The read-only viewer for shared books: one HTML file with a book or a flow
 * inlined (`<script id="howbook-data">`), which plays offline with no server
 * and no model. Hosted on its own, it reads a shared link's secret gist named
 * after "#" (`#gist=owner/id`); the id never leaves the browser.
 */
import * as React from "react";
import * as look from "../../src/shared/look";
import * as ReactDOM from "react-dom/client";
import type * as schema from "../../src/shared/schema";
import { BlockView } from "./components/Blocks";
import { Markdown, MdContext } from "./components/Markdown";
import { ScenePlayer } from "./components/ScenePlayer";
import "./styles.css";

type Data = { kind: "book"; book: schema.Book } | { kind: "flow"; flow: schema.Flow };

const REPO_URL = "https://github.com/evanl666/howbook";
const GIST_HASH = /^#gist=([\w-]+)\/([0-9a-f]{8,})$/i;
const GIST_FILE = "howbook.json";

function readData(): Data | null {
  const el = document.getElementById("howbook-data");
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as Data;
  } catch {
    return null;
  }
}

/** The raw gist a shared link points at, or null when the page has no link. */
function gistUrl(hash: string): string | null {
  const m = GIST_HASH.exec(hash.trim());
  return m ? `https://gist.githubusercontent.com/${m[1]}/${m[2]}/raw/${GIST_FILE}` : null;
}

function isData(x: unknown): x is Data {
  const d = x as { kind?: string; book?: { chapters?: unknown }; flow?: { scene?: unknown } };
  return (d?.kind === "book" && Array.isArray(d.book?.chapters)) || (d?.kind === "flow" && !!d.flow?.scene);
}

function Footer({ linked }: { linked?: boolean }) {
  return (
    <div className="viewer-foot">
      Made with{" "}
      <a href={REPO_URL} target="_blank" rel="noreferrer">
        HowBook
      </a>{" "}
      · press space to play, ← → to step
      <div className="viewer-import">{linked ? "Have HowBook? Paste this link into its box to keep your own copy you can edit and ask." : "Have HowBook? Drop this file on its home page to keep your own copy you can edit and ask."}</div>
    </div>
  );
}

function TagRow({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <div className="tags compact">
      {tags.map((t) => (
        <span key={t} className="tag viewer-tag">
          {t}
        </span>
      ))}
    </div>
  );
}

const NOTE_LABEL: Record<schema.NoteKind, string> = { highlight: "Highlight", note: "Note", later: "Read later", card: "Card" };

/** The sharer's notes and questions on one chapter, when they chose to include them. */
function ChapterExtras({ book, chapterId }: { book: schema.Book; chapterId: string }) {
  const notes = book.notes.filter((n) => n.anchor.chapterId === chapterId);
  const threads = book.threads.filter((t) => t.anchor.chapterId === chapterId && t.status === "done");
  if (!notes.length && !threads.length) return null;
  return (
    <div className="viewer-extras">
      {notes.length > 0 && (
        <div className="viewer-notes">
          <b>Notes</b>
          {notes.map((n) => (
            <div key={n.id} className="viewer-note">
              {n.anchor.quote && <blockquote>{n.anchor.quote}</blockquote>}
              {(n.text || n.front) && <p>{n.text || `${n.front} — ${n.back ?? ""}`}</p>}
              <span className="small muted">
                {NOTE_LABEL[n.kind]}
                {n.tags.length > 0 && ` · ${n.tags.join(", ")}`}
              </span>
            </div>
          ))}
        </div>
      )}
      {threads.map((t) => (
        <div key={t.id} className="thread viewer-thread">
          <div className="q">{t.question}</div>
          <div className="a">
            {t.answer.map((b) => (
              <BlockView key={b.id} block={b} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Sources({ sources }: { sources: schema.Source[] }) {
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
          </li>
        ))}
      </ol>
    </div>
  );
}

function FlowView({ flow, linked }: { flow: schema.Flow; linked?: boolean }) {
  return (
    <MdContext.Provider value={{ sources: flow.sources, glossary: [] }}>
      <div className="flow-page viewer">
        <h1>{flow.title}</h1>
        {flow.intro && <Markdown md={flow.intro} className="flow-intro" />}
        {flow.scene && <ScenePlayer scene={flow.scene} autoPlay globalKeys hideTitle />}
        <Sources sources={flow.sources} />
        <Footer linked={linked} />
      </div>
    </MdContext.Provider>
  );
}

function BookView({ book, linked }: { book: schema.Book; linked?: boolean }) {
  const chapters = book.chapters.filter((c) => c.status === "done");
  return (
    <MdContext.Provider value={{ sources: book.sources, glossary: book.glossary }}>
      <div className="viewer-book">
        <nav className="toc" aria-label="Contents">
          <div className="book-title">{book.title}</div>
          <div className="list" style={{ padding: 0 }}>
            {chapters.map((c, i) => (
              <a key={c.id} className="item" href={`#ch-${c.id}`}>
                <span className="n">{i + 1}</span>
                <span className="label">{c.title}</span>
              </a>
            ))}
          </div>
        </nav>
        <div className="reader">
          <div className="reader-col">
            <header className="book-cover">
              <h1>{book.title}</h1>
              {book.subtitle && <p className="subtitle">{book.subtitle}</p>}
              <TagRow tags={book.tags} />
            </header>
            {chapters.map((c, i) => (
              <section key={c.id} className="chapter" id={`ch-${c.id}`}>
                <h2>
                  <span className="n">{i + 1}</span>
                  {c.title}
                </h2>
                <TagRow tags={c.tags} />
                {c.goal && (
                  <p className="goal">
                    <span className="goal-k">Goal</span> {look.chapterGoal(c.goal)}
                  </p>
                )}
                {c.blocks.map((b) => (
                  <div key={b.id} className="block">
                    <BlockView block={b} />
                  </div>
                ))}
                <ChapterExtras book={book} chapterId={c.id} />
              </section>
            ))}
            {book.glossary.length > 0 && (
              <section className="chapter" id="glossary">
                <h2>Glossary</h2>
                <dl className="prose glossary">
                  {book.glossary.map((t) => (
                    <React.Fragment key={t.term}>
                      <dt>
                        <b>{t.term}</b>
                      </dt>
                      <dd style={{ margin: "0 0 10px" }}>{t.definition}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </section>
            )}
            <Sources sources={book.sources} />
            <Footer linked={linked} />
          </div>
        </div>
      </div>
    </MdContext.Provider>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="flow-page viewer">
      <div className="viewer-msg">{children}</div>
    </div>
  );
}

function Viewer() {
  const inline = React.useMemo(readData, []);
  const link = inline ? null : gistUrl(window.location.hash);
  const [state, setState] = React.useState<{ data?: Data; error?: string }>({});

  React.useEffect(() => {
    if (!link) return;
    let live = true;
    fetch(link)
      .then(async (res) => {
        if (res.status === 404) throw new Error("This link no longer works. The book was unpublished.");
        if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again in a minute.`);
        const data: unknown = await res.json().catch(() => null);
        if (!isData(data)) throw new Error("This link doesn't hold a HowBook.");
        return data;
      })
      .then((data) => live && setState({ data }))
      .catch((e: Error) => live && setState({ error: e instanceof TypeError ? "Couldn't reach GitHub. Check your connection." : e.message }));
    return () => void (live = false);
  }, [link]);

  const data = inline ?? state.data;
  React.useEffect(() => {
    if (data) document.title = `${data.kind === "book" ? data.book.title : data.flow.title} · HowBook`;
  }, [data]);

  if (data) return data.kind === "flow" ? <FlowView flow={data.flow} linked={!inline} /> : <BookView book={data.book} linked={!inline} />;
  if (state.error)
    return (
      <Message>
        <div className="error-line">{state.error}</div>
      </Message>
    );
  if (link)
    return (
      <Message>
        <span className="muted">Opening the book…</span>
      </Message>
    );
  return (
    <Message>
      <b>HowBook viewer</b>
      <p className="muted">Open a shared HowBook link to read it here. Nothing is stored on this page.</p>
      <a href={REPO_URL}>Get HowBook</a>
    </Message>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Viewer />);
