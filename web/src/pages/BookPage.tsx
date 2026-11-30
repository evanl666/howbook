import * as React from "react";
import * as look from "../../../src/shared/look";
import type * as schema from "../../../src/shared/schema";
import * as api from "../lib/api";
import * as hash from "../lib/hash";
import * as place from "../lib/place";
import * as router from "../lib/router";
import * as toastLib from "../lib/toast";
import { BlockView, type BlockHandlers } from "../components/Blocks";
import { Icon } from "../components/Icon";
import * as library from "../components/Library";
import { highlight, Markdown, MdContext } from "../components/Markdown";
import * as outline from "../components/Outline";
import * as refine from "../components/Refine";
import { ScenePlayer } from "../components/ScenePlayer";
import * as share from "../components/Share";
import { TagEditor } from "../components/Tags";
import { Menu, PageHead, ProgressFeed, SourceList, useElapsed } from "./FlowPage";

type Tab = "ask" | "notes" | "history";
type CodeRef = { file: string; startLine: number; endLine: number };
interface Pending {
  anchor: schema.Anchor;
  label: string;
  parentId?: string;
}

/** Longest quote kept from a selection; enough to find it again and to show it. */
const MAX_QUOTE_CHARS = 600;
/** Lines of context shown around referenced code in the drawer. */
const CODE_CONTEXT_LINES = 30;
/** Delay before jumping to a search hit, so diagrams have laid out and the scroll lands right. */
const ARRIVE_SCROLL_MS = 350;
/** Room above a selection the bar needs (sticky page head plus the bar); with less, the bar opens below the selection. */
const SEL_BAR_ROOM_PX = 110;
/** Gap kept between the selection bar and the edges of the reading column. */
const SEL_BAR_EDGE_PX = 8;
/** Pause in typing after which a note saves itself: short enough that closing the tab loses nothing, long enough not to save every key. */
const NOTE_SAVE_MS = 700;
/** Reading pace used for the "min read" estimate. */
const WORDS_PER_MINUTE = 220;
/** Below this width the questions panel is a bottom sheet (matches the 860px breakpoint in styles.css). */
const NARROW_SCREEN = "(max-width: 860px)";

const QUICK: { action: schema.AskAction; label: string }[] = [
  { action: "simpler", label: "Simpler" },
  { action: "example", label: "Example" },
  { action: "draw", label: "Draw it" },
  { action: "deeper", label: "Go deeper" },
  { action: "why", label: "Why?" },
];

const NOTE_KIND: Record<schema.NoteKind, { label: string; icon: string; color: string }> = {
  highlight: { label: "Highlight", icon: "highlighter", color: "var(--amber)" },
  note: { label: "Note", icon: "sticky", color: "var(--accent)" },
  later: { label: "Read later", icon: "bookmark", color: "var(--purple)" },
  card: { label: "Card", icon: "cards", color: "var(--green)" },
};

const MODE_LABEL: Record<schema.BookMode, string> = { topic: "From a topic", text: "From your text", repo: "From code", session: "From an agent session", diagram: "From a diagram" };
const LENGTH_LABEL: Record<string, string> = { short: "Short · 3 chapters", standard: "Standard · 5–6 chapters", deep: "Deep · 8–10 chapters" };
const LEVEL_LABEL: Record<schema.Level, string> = { beginner: "For beginners", intermediate: "Some background", expert: "Expert" };

function findBlock(book: schema.Book, anchor: schema.Anchor): schema.Block | undefined {
  return book.chapters.find((c) => c.id === anchor.chapterId)?.blocks.find((b) => b.id === anchor.blockId);
}

function wordCount(book: schema.Book): number {
  let n = 0;
  for (const c of book.chapters)
    for (const b of c.blocks) {
      if (b.type === "markdown" || b.type === "callout") n += b.md.split(/\s+/).length;
      if (b.type === "scene") n += b.scene.steps.reduce((a, s) => a + s.narration.split(/\s+/).length, 0);
    }
  return n;
}

function scrollToBlock(anchor: schema.Anchor): void {
  const el = document.querySelector(anchor.blockId ? `[data-block-id="${anchor.blockId}"]` : `[data-chapter-id="${anchor.chapterId}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("flash");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("flash");
}

/** Finds `quote` in the text under `root` and returns a DOM range over it. */
function rangeFor(root: Element, quote: string): Range | null {
  // Citation pills are not part of the text a reader quotes.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(".cite") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  let all = "";
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    nodes.push(n);
    all += n.data;
  }
  const norm = (s: string) => s.replace(/\s+/g, " ");
  // Compare with collapsed whitespace, then map back to raw offsets.
  const map: number[] = [];
  let flat = "";
  for (let i = 0; i < all.length; i++) {
    const ch = /\s/.test(all[i]!) ? " " : all[i]!;
    if (ch === " " && flat.endsWith(" ")) continue;
    flat += ch;
    map.push(i);
  }
  const q = norm(quote).trim();
  let at = flat.indexOf(q);
  let len = q.length;
  if (at < 0 && q.length > 40) {
    at = flat.indexOf(q.slice(0, 40));
    len = 40;
  }
  if (at < 0) return null;
  const start = map[at]!;
  const end = (map[at + len - 1] ?? start) + 1;
  const range = document.createRange();
  let offset = 0;
  let startSet = false;
  for (const n of nodes) {
    const next = offset + n.data.length;
    if (!startSet && start < next) {
      range.setStart(n, start - offset);
      startSet = true;
    }
    if (startSet && end <= next) {
      range.setEnd(n, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

export function BookPage({ id }: { id: string }) {
  const toast = toastLib.useToast();
  const actions = library.useLibraryActions();
  const folderPath = library.useFolderPath(id);
  const { doc: book, error, set } = api.useLive<schema.Book>("book", id);
  const [tab, setTab] = React.useState<Tab>("ask");
  // On a phone the panel covers half the screen: open it only when asked.
  const [marginOpen, setMarginOpen] = React.useState(() => !window.matchMedia(NARROW_SCREEN).matches);
  const [sharing, setSharing] = React.useState(false);
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [drawer, setDrawer] = React.useState<CodeRef | null>(null);
  const [sel, setSel] = React.useState<{ x: number; y: number; below: boolean; anchor: schema.Anchor } | null>(null);
  const [hashes, setHashes] = React.useState<Map<string, string>>(new Map());
  const [focusNote, setFocusNote] = React.useState<string | null>(null);
  const [activeChapter, setActiveChapter] = React.useState("");
  const [refining, setRefining] = React.useState<refine.Target | null>(null);
  const [editing, setEditing] = React.useState<refine.Target | null>(null);
  const [revisingChapter, setRevisingChapter] = React.useState<string | null>(null);
  const [tagging, setTagging] = React.useState<string | null>(null);
  const readerRef = React.useRef<HTMLDivElement>(null);
  const selBarRef = React.useRef<HTMLDivElement>(null);
  // Centred on the selection, but kept inside the reader so it never covers the chapter list or the margin.
  React.useLayoutEffect(() => {
    const bar = selBarRef.current;
    const column = readerRef.current?.getBoundingClientRect();
    if (!bar || !sel || !column) return;
    bar.style.left = `${place.barCenter(sel.x, bar.offsetWidth, column, SEL_BAR_EDGE_PX)}px`;
  }, [sel]);

  const md = React.useMemo(() => ({ sources: book?.sources ?? [], glossary: book?.glossary ?? [] }), [book?.sources, book?.glossary]);

  // Hashes of every block, to tell when a note's text changed under it.
  React.useEffect(() => {
    if (!book) return;
    let live = true;
    void (async () => {
      const m = new Map<string, string>();
      for (const c of book.chapters) for (const b of c.blocks) m.set(b.id, await hash.blockHash(b));
      if (live) setHashes(m);
    })();
    return () => {
      live = false;
    };
  }, [book?.chapters]);

  // Paint highlights over the text with the CSS Custom Highlight API (no DOM changes).
  React.useEffect(() => {
    if (!book || !("highlights" in CSS)) return;
    const timer = setTimeout(() => {
      const mark: Range[] = [];
      const later: Range[] = [];
      for (const n of book.notes) {
        if (!n.anchor.quote || !n.anchor.blockId) continue;
        const el = document.querySelector(`[data-block-id="${n.anchor.blockId}"] .block-body`);
        const r = el && rangeFor(el, n.anchor.quote);
        if (r) (n.kind === "later" ? later : mark).push(r);
      }
      CSS.highlights.set("hb-mark", new Highlight(...mark));
      CSS.highlights.set("hb-later", new Highlight(...later));
    }, 50);
    return () => clearTimeout(timer);
  }, [book?.notes, book?.chapters]);
  React.useEffect(
    () => () => {
      if ("highlights" in CSS) {
        CSS.highlights.delete("hb-mark");
        CSS.highlights.delete("hb-later");
      }
    },
    [],
  );

  // A search hit opens the book at the part it found (?at=block or ?ch=chapter).
  const arrived = React.useRef(false);
  React.useEffect(() => {
    if (!book || arrived.current) return;
    arrived.current = true;
    const q = new URLSearchParams(location.search);
    const at = q.get("at") ?? undefined;
    const ch = q.get("ch");
    if (!at && !ch) return;
    setTimeout(() => scrollToBlock({ chapterId: ch ?? "", blockId: at }), ARRIVE_SCROLL_MS);
  }, [book]);

  // Which chapter is on screen, for the contents.
  React.useEffect(() => {
    const main = document.getElementById("main");
    if (!main || !book) return;
    const h = () => {
      let current = "";
      for (const el of document.querySelectorAll<HTMLElement>("[data-chapter-id]")) {
        if (el.getBoundingClientRect().top < 160) current = el.dataset.chapterId!;
      }
      setActiveChapter(current);
      setSel(null);
    };
    main.addEventListener("scroll", h, { passive: true });
    return () => main.removeEventListener("scroll", h);
  }, [book?.chapters.length]);

  const onMouseUp = () => {
    setTimeout(() => {
      const s = window.getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return setSel(null);
      const range = s.getRangeAt(0).cloneRange();
      const elementOf = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement);
      // A triple-click runs into the next block; keep the selection to the block it started in.
      const el = elementOf(range.commonAncestorContainer)?.closest("[data-block-id]") ?? elementOf(range.startContainer)?.closest("[data-block-id] .block-body");
      if (el && !el.contains(range.endContainer)) range.setEnd(el, el.childNodes.length);
      const frag = range.cloneContents();
      frag.querySelectorAll(".cite").forEach((c) => c.remove());
      const text = (frag.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text) return setSel(null);
      const block = el?.closest("[data-block-id]") as HTMLElement | null;
      const chapter = el?.closest("[data-chapter-id]") as HTMLElement | null;
      if (!el || !chapter || !readerRef.current?.contains(el)) return setSel(null);
      const rect = range.getBoundingClientRect();
      const below = rect.top < SEL_BAR_ROOM_PX;
      setSel({
        x: rect.left + rect.width / 2,
        y: below ? rect.bottom : rect.top,
        below,
        anchor: { chapterId: chapter.dataset.chapterId!, blockId: block?.dataset.blockId, quote: text.slice(0, MAX_QUOTE_CHARS) },
      });
    });
  };

  const addNote = async (anchor: schema.Anchor, kind: schema.NoteKind, text = "") => {
    try {
      const res = await api.post<{ note: schema.Note; book: schema.Book }>(`/api/books/${id}/notes`, { anchor, kind, text });
      set(res.book);
      window.getSelection()?.removeAllRanges();
      setSel(null);
      if (kind === "note" || kind === "card") {
        setTab("notes");
        setMarginOpen(true);
        setFocusNote(res.note.id);
      } else toast(kind === "later" ? "Saved for later." : "Highlighted.");
      if (kind === "card") toast("Card made. It shows up in Review.");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const startAsk = (anchor: schema.Anchor, label: string, parentId?: string) => {
    setPending({ anchor, label, parentId });
    setTab("ask");
    setMarginOpen(true);
    setSel(null);
  };

  const ask = async (p: Pending, question: string, action: schema.AskAction) => {
    try {
      const res = await api.post<{ book: schema.Book; threadId: string }>(`/api/books/${id}/ask`, { anchor: p.anchor, question, action, parentId: p.parentId ?? null });
      set(res.book);
      setPending(null);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (error) return <div className="flow-page"><div className="error-line" style={{ marginTop: 40 }}>{error}</div></div>;
  if (!book) return <div className="working-box"><div className="spinner" /></div>;

  const exportScene = (blockId: string) => {
    window.location.href = `/api/books/${id}/scenes/${blockId}/export`;
  };
  const handlersFor = (chapterId: string): BlockHandlers => ({
    onAskStep: (block, step) => startAsk({ chapterId, blockId: block.id, stepId: step.id, quote: step.label }, `Step: ${step.label}`),
    onChangeStep: (block, step) => (setEditing(null), setRefining({ chapterId, blockId: block.id, stepId: step.id })),
    onOpenCode: book.repo ? setDrawer : undefined,
    onToast: toast,
    shareFor: (block) => [{ label: "Download this diagram (HTML)", icon: "download", run: () => exportScene(block.id) }],
  });

  const lead = book.chapters.find((c) => c.kind === "lead");
  const body = book.chapters.filter((c) => c.kind !== "lead");
  const scenes = book.chapters.reduce((a, c) => a + c.blocks.filter((b) => b.type === "scene").length, 0);
  const minutes = Math.max(1, Math.round(wordCount(book) / WORDS_PER_MINUTE));
  const writing = book.status === "researching" || book.status === "writing";
  const doneCount = body.filter((c) => c.status === "done").length;
  const origin = book.session
    ? `${look.AGENT_LABEL[book.session.agent]} session`
    : book.repo
      ? `From ${book.repo.name}`
      : book.materialKind === "pdf"
        ? "From a PDF"
        : book.materialKind === "link"
          ? "From a link"
          : MODE_LABEL[book.mode];
  const originLabel = book.imported ? `Shared · ${origin}` : origin;

  const isAt = (t: refine.Target | null, c: schema.Chapter, b: schema.Block) => t?.chapterId === c.id && t.blockId === b.id;
  const renderBlock = (c: schema.Chapter, b: schema.Block, content?: React.ReactNode) => {
    const changing = book.revising.filter((r) => r.chapterId === c.id && r.blockId === b.id);
    const kept = book.kept.includes(b.id);
    const editHere = isAt(editing, c, b) ? editing : null;
    return (
    <div key={b.id} className={`block${changing.some((r) => !r.error) ? " revising" : ""}${isAt(refining, c, b) ? " refining" : ""}`} data-block-id={b.id}>
      <div className="block-gutter">
        <button className="icon" title="Change this: expand, simplify, fix, add an example" aria-label="Change this" onClick={() => (setEditing(null), setRefining(isAt(refining, c, b) && !refining?.stepId ? null : { chapterId: c.id, blockId: b.id }))}>
          <Icon name="wand" />
        </button>
        <button className="icon" title="Ask about this" aria-label="Ask about this" onClick={() => startAsk({ chapterId: c.id, blockId: b.id }, blockLabel(b))}>
          <Icon name="message" />
        </button>
        <button className="icon" title="Add a note" aria-label="Add a note" onClick={() => void addNote({ chapterId: c.id, blockId: b.id }, "note")}>
          <Icon name="sticky" />
        </button>
      </div>
      {(notesByBlock.get(b.id) || threadsByBlock.get(b.id) || kept) && (
        <div className="block-marks">
          {kept && (
            <button className="kept" title="Kept: rewrites leave it as it is" onClick={() => setRefining({ chapterId: c.id, blockId: b.id })}>
              <Icon name="check" size={12} />
            </button>
          )}
          {threadsByBlock.get(b.id) ? (
            <button className="ask" title="Questions here" onClick={() => (setTab("ask"), setMarginOpen(true))}>
              {threadsByBlock.get(b.id)}
            </button>
          ) : null}
          {notesByBlock.get(b.id) ? (
            <button title="Notes here" onClick={() => (setTab("notes"), setMarginOpen(true))}>
              {notesByBlock.get(b.id)}
            </button>
          ) : null}
        </div>
      )}
      {editHere && b.type !== "scene" ? (
        <refine.BlockEditor book={book} block={b} target={editHere} set={set} onDone={() => setEditing(null)} />
      ) : (
        <div className="block-body">{content ?? <BlockView block={b} handlers={handlersFor(c.id)} />}</div>
      )}
      {editHere && b.type === "scene" && <refine.BlockEditor book={book} block={b} target={editHere} set={set} onDone={() => setEditing(null)} />}
      {changing.map((r) => (
        <refine.RevisingLine key={r.at} book={book} entry={r} set={set} />
      ))}
      {refining && isAt(refining, c, b) && (
        <refine.RefineBar
          book={book}
          block={b}
          target={refining}
          set={set}
          onEdit={() => (setEditing(refining), setRefining(null))}
          onClose={() => setRefining(null)}
        />
      )}
    </div>
    );
  };
  const notesByBlock = new Map<string, number>();
  for (const n of book.notes) if (n.anchor.blockId) notesByBlock.set(n.anchor.blockId, (notesByBlock.get(n.anchor.blockId) ?? 0) + 1);
  const threadsByBlock = new Map<string, number>();
  for (const t of book.threads) if (t.anchor.blockId && !t.parentId) threadsByBlock.set(t.anchor.blockId, (threadsByBlock.get(t.anchor.blockId) ?? 0) + 1);

  return (
    <MdContext.Provider value={md}>
      <div className={`book${marginOpen ? "" : " no-margin"}`}>
        <aside className="toc" aria-label="Contents">
          <button className="text back" onClick={() => router.navigate("/")}>
            <Icon name="back" size={14} />
            Library
          </button>
          <div className="book-title">{book.title}</div>
          {book.subtitle && <div className="book-sub">{book.subtitle}</div>}
          <div className="list" style={{ padding: 0 }}>
            {lead && (
              <button className={`item${activeChapter === lead.id ? " selected" : ""}`} onClick={() => scrollToBlock({ chapterId: lead.id })}>
                <span className="n">
                  <Icon name="play" size={11} />
                </span>
                <span className="label">{lead.title}</span>
              </button>
            )}
            {body.map((c, i) => (
              <button key={c.id} className={`item${activeChapter === c.id ? " selected" : ""}`} onClick={() => scrollToBlock({ chapterId: c.id })}>
                <span className="n">{i + 1}</span>
                <span className="label">{c.title}</span>
                {c.status !== "done" && <span className={`dot ${c.status === "writing" ? "working" : c.status === "error" ? "failed" : "pending"}`} />}
              </button>
            ))}
            {book.glossary.length > 0 && (
              <button className="item" onClick={() => document.getElementById("glossary")?.scrollIntoView({ behavior: "smooth" })}>
                <span className="n" />
                <span className="label muted">Glossary</span>
              </button>
            )}
            {book.sources.length > 0 && (
              <button className="item" onClick={() => document.getElementById("sources")?.scrollIntoView({ behavior: "smooth" })}>
                <span className="n" />
                <span className="label muted">Sources</span>
              </button>
            )}
          </div>
        </aside>

        <div className="reader-wrap" style={{ minWidth: 0 }}>
          <PageHead crumb={folderPath[folderPath.length - 1] ?? "Library"} title={book.title}>
            <button className="text" onClick={() => setSharing(true)} title="An HTML file or a link anyone can open">
              <Icon name="share" />
              Share
            </button>
            <Menu icon="list">
              {(close) => (
                <>
                  {(book.status === "error" || book.chapters.some((c) => c.status === "error")) && (
                    <button onClick={() => (close(), void api.post(`/api/books/${id}/retry`).catch((e: Error) => toast(e.message)))}>
                      <Icon name="retry" />
                      Retry what failed
                    </button>
                  )}
                  {writing && (
                    <button onClick={() => (close(), void api.post(`/api/books/${id}/cancel`))}>
                      <Icon name="stop" />
                      Stop writing
                    </button>
                  )}
                  <button onClick={() => (close(), setSharing(true))}>
                    <Icon name="share" />
                    Share…
                  </button>
                  <button onClick={() => (close(), actions.moveTo({ kind: "book", id, title: book.title }))}>
                    <Icon name="dir" />
                    Move to…
                  </button>
                  <button style={{ color: "var(--red)" }} onClick={() => (close(), actions.remove({ kind: "book", id, title: book.title }))}>
                    <Icon name="trash" />
                    Delete
                  </button>
                </>
              )}
            </Menu>
            <button className={`icon${marginOpen ? " on" : ""}`} onClick={() => setMarginOpen((x) => !x)} title="Questions and notes" aria-label="Toggle questions and notes">
              <Icon name="panel" />
            </button>
          </PageHead>
          {sharing && <share.ShareDialog book={book} onClose={() => setSharing(false)} />}

          <div className="reader" ref={readerRef} onMouseUp={onMouseUp}>
            <div className="reader-col">
              <header className="book-cover">
                <div className="kicker">
                  <span className="chip">{originLabel}</span>
                  <span className="meta">
                    {[LEVEL_LABEL[book.level], body.length > 0 && plural(body.length, "chapter"), scenes > 0 && plural(scenes, "diagram"), doneCount > 0 && `${minutes} min read`]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <BookTitle book={book} set={set} />
                {book.subtitle && <p className="subtitle">{book.subtitle}</p>}
                <AskedLine book={book} />
                <TagEditor tags={book.tags} label="Tag this book" onChange={(tags) => api.patch<{ book: schema.Book }>(`/api/books/${book.id}`, { tags }).then((r) => set(r.book))} />
                {writing && body.length > 0 && <WritingLine book={book} />}
              </header>

              {book.status === "error" && (
                <FailedLine message={book.error ?? "Something went wrong."} onRetry={() => void api.post(`/api/books/${id}/retry`).catch((e: Error) => toast(e.message))} />
              )}
              {lead && (
                <LeadSection
                  book={book}
                  chapter={lead}
                  renderBlock={renderBlock}
                  handlers={handlersFor(lead.id)}
                  onExport={exportScene}
                  set={set}
                />
              )}
              {book.status === "researching" && <ProgressFeed lines={book.progress} since={phaseStart(book)} running />}
              {book.depth === "full" && body.length > 0 && doneCount < body.length && (
                <outline.OutlineCard book={book} set={set} onToast={toast} onOpen={(chapterId) => scrollToBlock({ chapterId })} />
              )}

              {body.map((c, i) => (
                <section key={c.id} className="chapter" data-chapter-id={c.id} id={`ch-${c.id}`}>
                  <h2>
                    <span className="n">{i + 1}</span>
                    {c.title}
                    {c.status === "done" && (
                      <button className="icon ch-revise" title="Revise this chapter" aria-label="Revise this chapter" onClick={() => setRevisingChapter(revisingChapter === c.id ? null : c.id)}>
                        <Icon name="wand" size={15} />
                      </button>
                    )}
                    {!c.tags.length && tagging !== c.id && (
                      <button className="icon ch-revise" title="Tag this chapter" aria-label="Tag this chapter" onClick={() => setTagging(c.id)}>
                        <Icon name="tag" size={15} />
                      </button>
                    )}
                  </h2>
                  {(c.tags.length > 0 || tagging === c.id) && (
                    <TagEditor
                      tags={c.tags}
                      label="Tag this chapter"
                      open={tagging === c.id}
                      onClose={() => setTagging(null)}
                      onChange={(tags) => api.patch<{ book: schema.Book }>(`/api/books/${book.id}/chapters/${c.id}`, { tags }).then((r) => set(r.book))}
                    />
                  )}
                  {revisingChapter === c.id && <refine.ChapterRevise book={book} chapter={c} set={set} onClose={() => setRevisingChapter(null)} />}
                  {book.revising
                    .filter((r) => r.chapterId === c.id && !r.blockId)
                    .map((r) => (
                      <refine.RevisingLine key={r.at} book={book} entry={r} set={set} />
                    ))}
                  {c.goal && (
                  <p className="goal">
                    <span className="goal-k">Goal</span> {look.chapterGoal(c.goal)}
                  </p>
                )}
                  {c.status === "pending" && (
                    <div className="chapter-wait">
                      <span className="dot pending" />
                      Waiting to be written.
                    </div>
                  )}
                  {c.status === "writing" && (
                    <div className="chapter-wait">
                      <span className="spinner" />
                      Writing this chapter…
                    </div>
                  )}
                  {c.status === "error" && (
                    <FailedLine message={c.error ?? "This chapter could not be written."} onRetry={() => void api.post(`/api/books/${id}/retry`).catch((e: Error) => toast(e.message))} />
                  )}
                  {c.blocks.map((b) => renderBlock(c, b))}
                </section>
              ))}

              {book.depth === "full" && body.length > 0 && doneCount === body.length && (
                <div className="book-end">
                  <outline.AddChapter book={book} set={set} onToast={toast} />
                </div>
              )}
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
              <SourceList sources={book.sources} />
            </div>
          </div>
        </div>

        {marginOpen && (
          <aside className="margin" aria-label="Questions and notes">
            <div className="margin-head">
              <div className="switch small">
                <button className={tab === "ask" ? "on" : ""} onClick={() => setTab("ask")}>
                  Questions{book.threads.length ? ` · ${book.threads.filter((t) => !t.parentId).length}` : ""}
                </button>
                <button className={tab === "notes" ? "on" : ""} onClick={() => setTab("notes")}>
                  Notes{book.notes.length ? ` · ${book.notes.length}` : ""}
                </button>
                <button className={tab === "history" ? "on" : ""} onClick={() => setTab("history")} title="Every change, with undo">
                  History
                </button>
              </div>
              <span className="spacer" />
              <button className="icon" onClick={() => setMarginOpen(false)} aria-label="Close panel">
                <Icon name="x" />
              </button>
            </div>
            <div className="margin-body">
              {tab === "ask" ? (
                <AskPanel book={book} pending={pending} onCancel={() => setPending(null)} onAsk={ask} onFollow={startAsk} set={set} handlersFor={handlersFor} />
              ) : tab === "notes" ? (
                <NotesPanel book={book} hashes={hashes} set={set} focusNote={focusNote} onFocused={() => setFocusNote(null)} />
              ) : (
                <refine.HistoryPanel book={book} set={set} onShow={(chapterId) => scrollToBlock({ chapterId })} />
              )}
            </div>
          </aside>
        )}
      </div>

      {sel && (
        <div ref={selBarRef} className={`sel-bar${sel.below ? " below" : ""}`} style={{ left: sel.x, top: sel.y }} onMouseDown={(e) => e.preventDefault()}>
          <button onClick={() => void addNote(sel.anchor, "highlight")}>
            <Icon name="highlighter" size={14} />
            Highlight
          </button>
          <button onClick={() => void addNote(sel.anchor, "note")}>
            <Icon name="sticky" size={14} />
            Note
          </button>
          <button onClick={() => startAsk(sel.anchor, sel.anchor.quote ?? "")}>
            <Icon name="message" size={14} />
            Ask
          </button>
          {sel.anchor.blockId && (
            <button
              title="Expand, simplify, fix or add to this part"
              onClick={() => {
                setEditing(null);
                setRefining({ chapterId: sel.anchor.chapterId, blockId: sel.anchor.blockId!, quote: sel.anchor.quote });
                window.getSelection()?.removeAllRanges();
                setSel(null);
              }}
            >
              <Icon name="wand" size={14} />
              Change
            </button>
          )}
          <button onClick={() => void addNote(sel.anchor, "later")} title="Mark to come back to">
            <Icon name="bookmark" size={14} />
            Later
          </button>
          <button onClick={() => void addNote(sel.anchor, "card")} title="Make a review card">
            <Icon name="cards" size={14} />
            Card
          </button>
        </div>
      )}
      <refine.UndoPill book={book} set={set} onHistory={() => (setTab("history"), setMarginOpen(true))} />
      {drawer && book.repo && <CodeDrawer bookId={id} target={drawer} onClose={() => setDrawer(null)} />}
    </MdContext.Provider>
  );
}

/**
 * The opening diagram, big and playing, with its short explanation; below it,
 * ways to change it and to grow the answer into a full book in place.
 */
function LeadSection({
  book,
  chapter,
  renderBlock,
  handlers,
  onExport,
  set,
}: {
  book: schema.Book;
  chapter: schema.Chapter;
  renderBlock: (c: schema.Chapter, b: schema.Block, content?: React.ReactNode) => React.ReactNode;
  handlers: BlockHandlers;
  onExport: (blockId: string) => void;
  set: (b: schema.Book) => void;
}) {
  const toast = toastLib.useToast();
  const [instruction, setInstruction] = React.useState("");
  const [length, setLength] = React.useState("standard");
  const [busy, setBusy] = React.useState("");
  const scene = chapter.blocks.find((b) => b.type === "scene");
  const changing = chapter.status === "writing";
  const writing = book.status === "researching" || book.status === "writing";
  const quick = book.depth === "quick";
  const imported = book.mode === "diagram";

  const run = async (what: string, path: string, payload: unknown) => {
    setBusy(what);
    try {
      const res = await api.post<{ book: schema.Book }>(path, payload);
      set(res.book);
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="chapter lead-chapter" data-chapter-id={chapter.id} id={`ch-${chapter.id}`}>
      {chapter.blocks.map((b) =>
        b.type === "scene"
          ? renderBlock(
              chapter,
              b,
              <ScenePlayer
                scene={b.scene}
                autoPlay
                globalKeys={quick}
                onAskStep={handlers.onAskStep ? (st) => handlers.onAskStep!(b, st) : undefined}
                onChangeStep={handlers.onChangeStep ? (st) => handlers.onChangeStep!(b, st) : undefined}
                onOpenCode={handlers.onOpenCode}
                onToast={handlers.onToast}
                share={[{ label: "Download this diagram (HTML)", icon: "download", run: () => onExport(b.id) }]}
              />,
            )
          : renderBlock(chapter, b),
      )}
      {scene && (
        <div className="flow-tools">
          {imported && (
            <button className="secondary" disabled={!!busy || changing} onClick={() => void run("narrate", `/api/books/${book.id}/lead/narrate`, {})} title="Have AI explain each step: what it carries and why">
              <Icon name="wand" />
              Explain each step with AI
            </button>
          )}
          <form
            className="change-box"
            onSubmit={(e) => {
              e.preventDefault();
              if (!instruction.trim()) return;
              void run("edit", `/api/books/${book.id}/lead/edit`, { instruction }).then((ok) => ok && setInstruction(""));
            }}
          >
            <Icon name="wand" className="muted" />
            <input value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Change it… e.g. add what happens when the token has expired" disabled={!!busy || changing} aria-label="Change the diagram" />
            <button type="submit" className="send" disabled={!instruction.trim() || !!busy || changing} style={{ width: 30, height: 30, minHeight: 30, padding: 0 }} aria-label="Apply">
              {busy === "edit" || changing ? <span className="spinner" style={{ width: 12, height: 12, borderTopColor: "var(--bg)" }} /> : <Icon name="send" />}
            </button>
          </form>
        </div>
      )}
      {changing && (
        <div className="row small muted" style={{ marginTop: 8 }}>
          <span className="spinner" style={{ width: 14, height: 14 }} />
          Redrawing. The diagram above still plays.
        </div>
      )}
      {chapter.error && !changing && (
        <div className="error-line" style={{ marginTop: 8 }}>
          <Icon name="x" />
          {chapter.error}
        </div>
      )}
      {quick && !writing && book.status !== "error" && (
        <div className="grow-card">
          <div className="grow-text">
            <b>{book.session ? "Want the whole story?" : "Want to really learn it?"}</b>
            <span>
              {book.session
                ? "Grow this into a full walkthrough: what the agent did, the forks it took and the bugs it hit, chapter by chapter, each step linked to the session."
                : "Grow this into a book right here: chapters with more diagrams, a quiz in each, and every claim cited. Ask about any line as you read."}
            </span>
          </div>
          <div className="grow-actions">
            <select value={length} onChange={(e) => setLength(e.target.value)} aria-label="Length">
              {Object.entries(LENGTH_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button className="primary" disabled={!!busy} onClick={() => void run("grow", `/api/books/${book.id}/grow`, { length })}>
              {busy === "grow" ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="book" />}
              Grow into a book
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** When the current stage began: growing a quick book restarts the clock. */
function phaseStart(book: schema.Book): string {
  const grew = [...book.progress].reverse().find((p) => p.text.startsWith("Growing into"));
  return grew?.at ?? book.createdAt;
}

/** "1 chapter", "3 chapters". */
function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}


/**
 * A failed book or chapter: what stopped in one line, the provider's own reason
 * (e.g. "try again at 11:14 AM") quietly under it, and Retry.
 *
 * @param message A failure line such as "Codex stopped without an answer: You've hit your usage limit…".
 */
function FailedLine({ message, onRetry }: { message: string; onRetry: () => void }) {
  const cut = message.indexOf(": ");
  const head = cut > 0 ? message.slice(0, cut) : message;
  const why = cut > 0 ? message.slice(cut + 2) : "";
  return (
    <div className="failed-line">
      <Icon name="x" />
      <div className="failed-text">
        <div className="failed-head">{head}</div>
        {why && <div className="failed-why">{why}</div>}
      </div>
      <button className="secondary" onClick={onRetry}>
        <Icon name="retry" />
        Retry
      </button>
    </div>
  );
}
/** The reader's full question, once, small and muted, when the title says it differently. */
function AskedLine({ book }: { book: schema.Book }) {
  const [open, setOpen] = React.useState(false);
  const asked = book.prompt.replace(/\s+/g, " ").trim();
  if (!asked || asked.toLowerCase() === book.title.trim().toLowerCase()) return null;
  return (
    <p className={`asked${open ? " open" : ""}`}>
      <span className="label">You asked</span>
      <span className="q" title={open ? undefined : "Show all"} onClick={() => setOpen(true)}>
        {asked}
      </span>
    </p>
  );
}

/** The book's title; click to rename it. A renamed book keeps its name when it grows. */
function BookTitle({ book, set }: { book: schema.Book; set: (b: schema.Book) => void }) {
  const toast = toastLib.useToast();
  const [editing, setEditing] = React.useState(false);
  const [text, setText] = React.useState(book.title);
  if (!editing)
    return (
      <h1 className="book-title" title="Click to rename" onClick={() => (setText(book.title), setEditing(true))}>
        {book.title}
      </h1>
    );
  const save = () => {
    setEditing(false);
    if (!text.trim() || text.trim() === book.title) return;
    void api
      .patch<{ book: schema.Book }>(`/api/books/${book.id}`, { title: text })
      .then((r) => set(r.book))
      .catch((e: Error) => toast(e.message));
  };
  return (
    <input
      className="title-input"
      value={text}
      autoFocus
      aria-label="Book title"
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") setEditing(false);
      }}
    />
  );
}

function WritingLine({ book }: { book: schema.Book }) {
  const elapsed = useElapsed(phaseStart(book), true);
  const body = book.chapters.filter((c) => c.kind !== "lead");
  const done = body.filter((c) => c.status === "done").length;
  const last = book.progress[book.progress.length - 1]?.text;
  return (
    <div className="row small muted" style={{ marginTop: 14 }}>
      <span className="spinner" style={{ width: 14, height: 14 }} />
      <span>
        {done} of {body.length} chapters ready · {elapsed}
      </span>
      {last && <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>· {last}</span>}
    </div>
  );
}

function blockLabel(b: schema.Block): string {
  switch (b.type) {
    case "markdown":
      return b.md.replace(/[#*_`>]/g, "").slice(0, 140);
    case "scene":
      return `Diagram: ${b.scene.title}`;
    case "callout":
      return b.title ?? b.md.slice(0, 140);
    case "code":
      return b.ref ? `${b.ref.file}:${b.ref.startLine}` : "Code";
    case "quiz":
      return b.question;
  }
}

function anchorLabel(book: schema.Book, anchor: schema.Anchor): string {
  if (anchor.quote) return anchor.quote;
  const b = findBlock(book, anchor);
  if (!b) return book.chapters.find((c) => c.id === anchor.chapterId)?.title ?? "";
  if (anchor.stepId && b.type === "scene") {
    const step = [...b.scene.steps, ...(b.scene.branches ?? []).flatMap((x) => x.steps)].find((s) => s.id === anchor.stepId);
    if (step) return `Step: ${step.label}`;
  }
  return blockLabel(b);
}

function AskBox({ label, onCancel, onAsk, placeholder }: { label: string; onCancel: () => void; onAsk: (q: string, a: schema.AskAction) => Promise<void>; placeholder?: string }) {
  const [q, setQ] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const send = async (action: schema.AskAction, text = q) => {
    if (action === "custom" && !text.trim()) return;
    setSending(true);
    await onAsk(text, action);
    setSending(false);
  };
  return (
    <div className="ask-box">
      {label && <div className="anchor-quote">{label}</div>}
      <textarea
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={placeholder ?? "What don't you get? Ask anything."}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send("custom");
          }
          if (e.key === "Escape") onCancel();
        }}
        disabled={sending}
      />
      <div className="row" style={{ gap: 4 }}>
        <div className="quick">
          {QUICK.map((x) => (
            <button key={x.action} onClick={() => void send(x.action, "")} disabled={sending}>
              {x.label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="icon" onClick={onCancel} aria-label="Cancel">
          <Icon name="x" />
        </button>
        <button className="send" style={{ width: 28, height: 28, padding: 0 }} onClick={() => void send("custom")} disabled={sending || !q.trim()} aria-label="Ask">
          {sending ? <span className="spinner" style={{ width: 12, height: 12, borderTopColor: "var(--bg)" }} /> : <Icon name="send" />}
        </button>
      </div>
    </div>
  );
}

function AskPanel(props: {
  book: schema.Book;
  pending: Pending | null;
  onCancel: () => void;
  onAsk: (p: Pending, q: string, a: schema.AskAction) => Promise<void>;
  onFollow: (anchor: schema.Anchor, label: string, parentId?: string) => void;
  set: (b: schema.Book) => void;
  handlersFor: (chapterId: string) => BlockHandlers;
}) {
  const { book, pending } = props;
  const roots = book.threads.filter((t) => !t.parentId).reverse();
  return (
    <>
      {pending && !pending.parentId && <AskBox label={pending.label} onCancel={props.onCancel} onAsk={(q, a) => props.onAsk(pending, q, a)} />}
      {!pending && roots.length === 0 && (
        <div className="margin-empty">
          <b>Stuck on something?</b>
          <br />
          Select any sentence and press <b>Ask</b>, or press <b>Ask</b> under a diagram step. Answers can come with their own diagrams, and you can keep asking.
        </div>
      )}
      {roots.map((t) => (
        <ThreadView key={t.id} thread={t} {...props} />
      ))}
    </>
  );
}

function ThreadView(props: {
  thread: schema.Thread;
  book: schema.Book;
  pending: Pending | null;
  onCancel: () => void;
  onAsk: (p: Pending, q: string, a: schema.AskAction) => Promise<void>;
  onFollow: (anchor: schema.Anchor, label: string, parentId?: string) => void;
  set: (b: schema.Book) => void;
  handlersFor: (chapterId: string) => BlockHandlers;
}) {
  const toast = toastLib.useToast();
  const { thread: t, book } = props;
  const children = book.threads.filter((x) => x.parentId === t.id);
  const isRoot = !t.parentId;
  const merge = async () => {
    try {
      const res = await api.post<{ book: schema.Book }>(`/api/books/${book.id}/threads/${t.id}/merge`);
      props.set(res.book);
      toast("Added to the book, right after the part you asked about.");
      setTimeout(() => scrollToBlock(t.anchor), 100);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async () => {
    const res = await api.del<{ book: schema.Book }>(`/api/books/${book.id}/threads/${t.id}`);
    props.set(res.book);
  };
  const body = (
    <div className={`thread${t.mergedAt ? " merged" : ""}`}>
      {isRoot && (
        <div className="anchor-quote jump" onClick={() => scrollToBlock(t.anchor)} title="Show in the book">
          {anchorLabel(book, t.anchor)}
        </div>
      )}
      <div className="q">{t.question}</div>
      <div className="a">
        {t.status === "thinking" && (
          <div className="row small muted">
            <span className="spinner" style={{ width: 14, height: 14 }} />
            Thinking… answers with a diagram take a minute.
          </div>
        )}
        {t.status === "error" && <div className="error-line small">{t.error ?? "No answer this time."}</div>}
        {t.status === "done" && t.answer.map((b) => <BlockView key={b.id} block={b} compact handlers={props.handlersFor(t.anchor.chapterId)} />)}
      </div>
      {t.status !== "thinking" && (
        <div className="acts">
          <button className="text" onClick={() => props.onFollow(t.anchor, "", t.id)}>
            <Icon name="message" size={14} />
            Follow up
          </button>
          {isRoot && t.status === "done" && !t.mergedAt && (
            <button className="text" onClick={() => void merge()} title="Put this answer into the chapter, right after what you asked about">
              <Icon name="plus" size={14} />
              Add to book
            </button>
          )}
          <span className="spacer" />
          <button className="icon" onClick={() => void remove()} aria-label="Delete question" title="Delete">
            <Icon name="trash" />
          </button>
        </div>
      )}
      {(children.length > 0 || props.pending?.parentId === t.id) && (
        <div className="follow">
          {children.map((c) => (
            <ThreadView key={c.id} {...props} thread={c} />
          ))}
          {props.pending?.parentId === t.id && <AskBox label="" placeholder="Ask a follow-up…" onCancel={props.onCancel} onAsk={(q, a) => props.onAsk(props.pending!, q, a)} />}
        </div>
      )}
    </div>
  );
  return isRoot ? <div className="card">{body}</div> : body;
}

function NotesPanel({ book, hashes, set, focusNote, onFocused }: { book: schema.Book; hashes: Map<string, string>; set: (b: schema.Book) => void; focusNote: string | null; onFocused: () => void }) {
  const [filter, setFilter] = React.useState<schema.NoteKind | "all">("all");
  const [tag, setTag] = React.useState<string | null>(null);
  const allTags = [...new Set(book.notes.flatMap((n) => n.tags))].sort();
  const order = new Map<string, number>();
  let k = 0;
  for (const c of book.chapters) {
    order.set(c.id, k++);
    for (const b of c.blocks) order.set(b.id, k++);
  }
  const notes = book.notes
    .filter((n) => (filter === "all" || n.kind === filter) && (!tag || !allTags.includes(tag) || n.tags.includes(tag)))
    .sort((a, b) => (order.get(a.anchor.blockId ?? a.anchor.chapterId) ?? 0) - (order.get(b.anchor.blockId ?? b.anchor.chapterId) ?? 0));
  const counts = (kind: schema.NoteKind) => book.notes.filter((n) => n.kind === kind).length;
  if (!book.notes.length)
    return (
      <div className="margin-empty">
        <b>Make it yours.</b>
        <br />
        Select text to <b>highlight</b> it, write a <b>note</b>, mark it to read <b>later</b>, or turn it into a <b>card</b> you review in a few days so it sticks.
      </div>
    );
  return (
    <>
      <div className="filters">
        <div className="switch small">
          <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
            All
          </button>
          {(Object.keys(NOTE_KIND) as schema.NoteKind[]).map((kind) =>
            counts(kind) ? (
              <button key={kind} className={filter === kind ? "on" : ""} onClick={() => setFilter(kind)}>
                {NOTE_KIND[kind].label} {counts(kind)}
              </button>
            ) : null,
          )}
        </div>
        {allTags.length > 0 && (
          <div className="tag-filter" role="group" aria-label="Filter notes by tag">
            {allTags.map((t) => (
              <button key={t} className={`tag${tag === t ? " on" : ""}`} onClick={() => setTag(tag === t ? null : t)} aria-pressed={tag === t}>
                #{t}
              </button>
            ))}
          </div>
        )}
      </div>
      {notes.map((n) => (
        <NoteCard key={n.id} note={n} book={book} stale={!!n.blockHash && !!n.anchor.blockId && hashes.has(n.anchor.blockId) && hashes.get(n.anchor.blockId) !== n.blockHash} set={set} focus={focusNote === n.id} onFocused={onFocused} />
      ))}
    </>
  );
}

function NoteCard({ note, book, stale, set, focus, onFocused }: { note: schema.Note; book: schema.Book; stale: boolean; set: (b: schema.Book) => void; focus: boolean; onFocused: () => void }) {
  const toast = toastLib.useToast();
  const [text, setText] = React.useState(note.text);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const kind = NOTE_KIND[note.kind];
  // What the server has, and what is typed: a save from another tab only replaces the text when nothing here is unsaved.
  const saved = React.useRef(note.text);
  const typed = React.useRef(note.text);
  typed.current = text;
  const url = `/api/books/${book.id}/notes/${note.id}`;
  React.useEffect(() => {
    if (typed.current === saved.current) setText(note.text);
    saved.current = note.text;
  }, [note.text]);
  const flush = React.useCallback(
    (keepalive = false) => {
      const body = typed.current;
      if (body === saved.current) return;
      saved.current = body;
      if (keepalive) {
        void fetch(url, { method: "PATCH", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ text: body }) });
        return;
      }
      void api
        .patch<{ book: schema.Book }>(url, { text: body })
        .then((r) => set(r.book))
        .catch((e: Error) => toast(e.message));
    },
    [url, set, toast],
  );
  React.useEffect(() => {
    if (text === saved.current) return;
    const timer = setTimeout(() => flush(), NOTE_SAVE_MS);
    return () => clearTimeout(timer);
  }, [text, flush]);
  React.useEffect(() => {
    const leave = () => flush(true);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [flush]);
  React.useEffect(() => {
    if (focus) {
      ref.current?.focus();
      ref.current?.scrollIntoView({ block: "nearest" });
      onFocused();
    }
  }, [focus, onFocused]);
  const save = async (patch: Record<string, unknown>) => {
    const res = await api.patch<{ book: schema.Book }>(`/api/books/${book.id}/notes/${note.id}`, patch);
    set(res.book);
  };
  const due = note.reviewDue ? Math.round((Date.parse(note.reviewDue) - Date.now()) / 86_400_000) : null;
  return (
    <div className={`card note-card${note.done ? " done" : ""}`}>
      <div className="kind">
        <Icon name={kind.icon} size={13} />
        <span style={{ color: kind.color }}>{kind.label}</span>
        {note.kind === "card" && due !== null && <span className="muted">· {due <= 0 ? "due now" : `review in ${due}d`}</span>}
        <span className="spacer" />
        {note.kind === "later" && (
          <label className="opt" title="Done">
            <input type="checkbox" checked={!!note.done} onChange={(e) => void save({ done: e.target.checked })} />
            done
          </label>
        )}
        <button className="icon" style={{ width: 24, height: 24, minHeight: 24 }} aria-label="Delete note" onClick={async () => set((await api.del<{ book: schema.Book }>(`/api/books/${book.id}/notes/${note.id}`)).book)}>
          <Icon name="trash" size={14} />
        </button>
      </div>
      <div className="anchor-quote jump" onClick={() => scrollToBlock(note.anchor)}>
        {anchorLabel(book, note.anchor)}
      </div>
      {note.kind !== "highlight" || text ? (
        <textarea
          ref={ref}
          value={text}
          rows={Math.min(8, Math.max(1, Math.ceil(text.length / 38)))}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => flush()}
          placeholder={note.kind === "card" ? (note.front ?? "Question to ask yourself later…") : "Write a note…"}
        />
      ) : null}
      <TagEditor compact tags={note.tags} label="Tag this note" onChange={(tags) => save({ tags })} />
      {stale && (
        <div className="stale">
          <Icon name="refresh" size={12} />
          <span style={{ flex: 1 }}>The book changed here since you wrote this.</span>
          <button className="text small" onClick={() => void save({ confirm: true }).catch((e: Error) => toast(e.message))} title="The note still fits the new text">
            Still right
          </button>
        </div>
      )}
    </div>
  );
}

function CodeDrawer({ bookId, target, onClose }: { bookId: string; target: CodeRef; onClose: () => void }) {
  const start = Math.max(1, target.startLine - CODE_CONTEXT_LINES);
  const end = target.endLine + CODE_CONTEXT_LINES;
  const { data, error } = api.useFetch<{ file: string; start: number; end: number; total: number; text: string }>(
    `/api/books/${bookId}/file?path=${encodeURIComponent(target.file)}&start=${start}&end=${end}`,
  );
  const hlRef = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    hlRef.current?.scrollIntoView({ block: "center" });
  }, [data]);
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  const ext = target.file.split(".").pop() ?? "";
  const html = data ? highlight(data.text, ext) : "";
  return (
    <>
      <div className="drawer-back" onClick={onClose} />
      <div className="drawer" role="dialog" aria-label={target.file}>
        <div className="drawer-head">
          <Icon name="file" size={14} />
          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
            {target.file}
            <span className="muted">
              :{target.startLine}–{target.endLine}
            </span>
          </span>
          <button className="icon" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="drawer-body">
          {error && <div className="error-line" style={{ margin: 16 }}>{error}</div>}
          {data && (
            <pre className="code-block" style={{ border: 0, margin: 0, background: "none" }}>
              <code>
                {html.split("\n").map((l, i) => {
                  const n = data.start + i;
                  const on = n >= target.startLine && n <= target.endLine;
                  return (
                    <span key={i} className={`line${on ? " hl" : ""}`} ref={n === target.startLine ? hlRef : undefined}>
                      <span className="ln">{n}</span>
                      <span dangerouslySetInnerHTML={{ __html: l || " " }} />
                    </span>
                  );
                })}
              </code>
            </pre>
          )}
        </div>
      </div>
    </>
  );
}

export { Markdown };
