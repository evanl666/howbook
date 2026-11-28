/**
 * The exported, read-only viewer: one HTML file with a book or a flow inlined
 * (`<script id="howbook-data">`). Plays offline; no server, no model.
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

function readData(): Data | null {
  const el = document.getElementById("howbook-data");
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as Data;
  } catch {
    return null;
  }
}

function Footer() {
  return (
    <div className="viewer-foot">
      Made with{" "}
      <a href={REPO_URL} target="_blank" rel="noreferrer">
        HowBook
      </a>{" "}
      · press space to play, ← → to step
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

function FlowView({ flow }: { flow: schema.Flow }) {
  return (
    <MdContext.Provider value={{ sources: flow.sources, glossary: [] }}>
      <div className="flow-page viewer">
        <h1>{flow.title}</h1>
        {flow.intro && <Markdown md={flow.intro} className="flow-intro" />}
        {flow.scene && <ScenePlayer scene={flow.scene} autoPlay globalKeys hideTitle />}
        <Sources sources={flow.sources} />
        <Footer />
      </div>
    </MdContext.Provider>
  );
}

function BookView({ book }: { book: schema.Book }) {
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
            </header>
            {chapters.map((c, i) => (
              <section key={c.id} className="chapter" id={`ch-${c.id}`}>
                <h2>
                  <span className="n">{i + 1}</span>
                  {c.title}
                </h2>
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
            <Footer />
          </div>
        </div>
      </div>
    </MdContext.Provider>
  );
}

function Viewer() {
  const data = readData();
  if (!data) return <div className="flow-page"><div className="error-line" style={{ marginTop: 40 }}>This file has no HowBook data in it.</div></div>;
  return data.kind === "flow" ? <FlowView flow={data.flow} /> : <BookView book={data.book} />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Viewer />);
