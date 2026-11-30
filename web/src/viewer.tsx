/**
 * The read-only viewer for shared books: one HTML file with a book or a flow
 * inlined (`<script id="howbook-data">`), which plays offline with no server
 * and no model. Hosted on its own, it reads the book a link names after "#":
 * a secret gist (`#gist=owner/id`, the id never leaves the browser) or a file
 * on the same site (`#src=gallery/x.json`). With no link it shows the gallery
 * of example books when the site has one (`gallery/index.json`).
 */
import * as React from "react";
import * as links from "../../src/shared/links";
import * as look from "../../src/shared/look";
import * as ReactDOM from "react-dom/client";
import type * as schema from "../../src/shared/schema";
import { type BlockHandlers, BlockView } from "./components/Blocks";
import { Markdown, MdContext } from "./components/Markdown";
import { ScenePlayer } from "./components/ScenePlayer";
import "./styles.css";

type Data = { kind: "book"; book: schema.Book } | { kind: "flow"; flow: schema.Flow };

const REPO_URL = "https://github.com/evanl666/howbook";
const GALLERY_INDEX = "gallery/index.json";

/** One book in `gallery/index.json`, written by scripts/gallery.ts. */
interface GalleryItem {
  file: string;
  title: string;
  kind: "session" | "repo" | "question" | "article";
  label: string;
  blurb: string;
  chapters: number;
  diagrams: number;
}

function readData(): Data | null {
  const el = document.getElementById("howbook-data");
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as Data;
  } catch {
    return null;
  }
}

/** The JSON a link points at (a gist or a file on this site), or null when the page has no link. */
function dataLink(hash: string): string | null {
  return links.gistDataUrl(hash) ?? links.srcDataUrl(window.location.href, hash);
}

/** Scrolls to a part of the book without touching "#", which holds the link to the book itself. */
function jump(e: React.MouseEvent, id: string) {
  e.preventDefault();
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function isData(x: unknown): x is Data {
  const d = x as { kind?: string; book?: { chapters?: unknown }; flow?: { scene?: unknown } };
  return (d?.kind === "book" && Array.isArray(d.book?.chapters)) || (d?.kind === "flow" && !!d.flow?.scene);
}

/** `linked`: opened from a link, not a file. `home`: the gallery itself, which has no book to copy. */
function Footer({ linked, home }: { linked?: boolean; home?: boolean }) {
  return (
    <div className="viewer-foot">
      Made with{" "}
      <a href={REPO_URL} target="_blank" rel="noreferrer">
        HowBook
      </a>{" "}
      · press space to play, ← → to step
      {!home && <div className="viewer-import">{linked ? "Have HowBook? Paste this link into its box to keep your own copy you can edit and ask." : "Have HowBook? Drop this file on its home page to keep your own copy you can edit and ask."}</div>}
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

function BackToGallery() {
  return (
    <a className="viewer-back" href="#">
      ← Gallery
    </a>
  );
}

function FlowView({ flow, linked, gallery }: { flow: schema.Flow; linked?: boolean; gallery?: boolean }) {
  return (
    <MdContext.Provider value={{ sources: flow.sources, glossary: [] }}>
      <div className="flow-page viewer">
        {gallery && <BackToGallery />}
        <h1>{flow.title}</h1>
        {flow.intro && <Markdown md={flow.intro} className="flow-intro" />}
        {flow.scene && <ScenePlayer scene={flow.scene} autoPlay globalKeys hideTitle />}
        <Sources sources={flow.sources} />
        <Footer linked={linked} />
      </div>
    </MdContext.Provider>
  );
}

/** In a book about a GitHub repo, code refs open those lines on GitHub at the book's commit; elsewhere they stay plain labels. */
function codeOnGitHub(repo: schema.Book["repo"]): BlockHandlers | undefined {
  if (!repo || !links.githubLines(repo, { file: "x", startLine: 1, endLine: 1 })) return undefined;
  return {
    onOpenCode: (ref) => {
      const url = links.githubLines(repo, ref);
      if (url) window.open(url, "_blank", "noopener");
    },
  };
}

function BookView({ book, linked, gallery }: { book: schema.Book; linked?: boolean; gallery?: boolean }) {
  const chapters = book.chapters.filter((c) => c.status === "done");
  const handlers = codeOnGitHub(book.repo);
  return (
    <MdContext.Provider value={{ sources: book.sources, glossary: book.glossary }}>
      <div className="viewer-book">
        <nav className="toc" aria-label="Contents">
          <div className="book-title">{book.title}</div>
          <div className="list" style={{ padding: 0 }}>
            {chapters.map((c, i) => (
              <a key={c.id} className="item" href={`#ch-${c.id}`} onClick={(e) => jump(e, `ch-${c.id}`)}>
                <span className="n">{i + 1}</span>
                <span className="label">{c.title}</span>
              </a>
            ))}
          </div>
        </nav>
        <div className="reader">
          <div className="reader-col">
            <header className="book-cover">
              {gallery && <BackToGallery />}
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
                    <BlockView block={b} handlers={handlers} />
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

const KIND_ORDER: GalleryItem["kind"][] = ["session", "repo", "question", "article"];
const KIND_HEADING: Record<GalleryItem["kind"], string> = {
  session: "How a coding agent built it",
  repo: "How a repo works",
  question: "Questions",
  article: "Articles",
};

function Gallery({ items }: { items: GalleryItem[] }) {
  return (
    <div className="viewer gallery">
      <header className="gallery-head">
        <h1>HowBook gallery</h1>
        <p className="muted">
          Books made with HowBook: what a coding agent actually did, how well-known repos work, and big questions answered step by step. Every diagram plays; press space.
        </p>
        <a className="gallery-get" href={REPO_URL}>
          Get HowBook
        </a>
      </header>
      {KIND_ORDER.map((kind) => {
        const group = items.filter((i) => i.kind === kind);
        if (!group.length) return null;
        return (
          <section key={kind} className="gallery-group">
            <h2>{KIND_HEADING[kind]}</h2>
            <div className="gallery-grid">
              {group.map((i) => (
                <a key={i.file} className="gallery-card" href={`#src=gallery/${i.file}`}>
                  <span className="gallery-label">{i.label}</span>
                  <b>{i.title}</b>
                  <span className="gallery-blurb">{i.blurb}</span>
                  <span className="small muted">
                    {i.chapters === 1 ? "1 chapter" : `${i.chapters} chapters`} · {i.diagrams === 1 ? "1 diagram" : `${i.diagrams} diagrams`}
                  </span>
                </a>
              ))}
            </div>
          </section>
        );
      })}
      <Footer home />
    </div>
  );
}

function useHash(): string {
  const [hash, setHash] = React.useState(window.location.hash);
  React.useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function Viewer() {
  const inline = React.useMemo(readData, []);
  const hash = useHash();
  const link = inline ? null : dataLink(hash);
  const fromSite = !!link && !!links.srcPath(hash);
  const [state, setState] = React.useState<{ link?: string; data?: Data; error?: string }>({});
  const [gallery, setGallery] = React.useState<GalleryItem[] | null | undefined>(undefined);

  React.useEffect(() => {
    if (!link) return;
    let live = true;
    setState({ link });
    fetch(link)
      .then(async (res) => {
        if (res.status === 404) throw new Error(fromSite ? "This book isn't here any more." : "This link no longer works. The book was unpublished.");
        if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again in a minute.`);
        const data: unknown = await res.json().catch(() => null);
        if (!isData(data)) throw new Error("This link doesn't hold a HowBook.");
        return data;
      })
      .then((data) => {
        if (!live) return;
        setState({ link, data });
        window.scrollTo(0, 0);
      })
      .catch((e: Error) => live && setState({ link, error: e instanceof TypeError ? "Couldn't reach GitHub. Check your connection." : e.message }));
    return () => void (live = false);
  }, [link, fromSite]);

  React.useEffect(() => {
    if (inline || link || gallery !== undefined) return;
    fetch(GALLERY_INDEX)
      .then((res) => (res.ok ? res.json() : null))
      .then((d: { books?: GalleryItem[] } | null) => setGallery(Array.isArray(d?.books) && d.books.length ? d.books : null))
      .catch(() => setGallery(null));
  }, [inline, link, gallery]);

  const data = inline ?? (state.link === link ? state.data : undefined);
  React.useEffect(() => {
    document.title = data ? `${data.kind === "book" ? data.book.title : data.flow.title} · HowBook` : "HowBook";
  }, [data]);

  if (data)
    return data.kind === "flow" ? (
      <FlowView flow={data.flow} linked={!inline} gallery={fromSite} />
    ) : (
      <BookView book={data.book} linked={!inline} gallery={fromSite} />
    );
  if (link && state.link === link && state.error)
    return (
      <Message>
        <div className="error-line">{state.error}</div>
        {fromSite && <BackToGallery />}
      </Message>
    );
  if (link)
    return (
      <Message>
        <span className="muted">Opening the book…</span>
      </Message>
    );
  if (gallery) return <Gallery items={gallery} />;
  if (gallery === undefined) return null;
  return (
    <Message>
      <b>HowBook viewer</b>
      <p className="muted">Open a shared HowBook link to read it here. Nothing is stored on this page.</p>
      <a href={REPO_URL}>Get HowBook</a>
    </Message>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Viewer />);
