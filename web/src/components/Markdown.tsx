/**
 * Markdown with HowBook's two additions: `[s1]` becomes a citation chip for
 * that source, and glossary terms get a hover definition the first time they
 * appear in a block.
 */
import * as React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/common";
import type * as schema from "../../../src/shared/schema";

export interface MdContext {
  sources: schema.Source[];
  glossary: schema.Term[];
}

export const MdContext = React.createContext<MdContext>({ sources: [], glossary: [] });

/** `[s3]`, `[c12]`, or a session step like `[e214]` (long sessions run to thousands of steps). */
const CITE = /\[([a-z]{1,2}\d{1,5})\]/g;
/** Terms shorter than this match too much ordinary text to be worth underlining. */
const MIN_TERM_CHARS = 3;

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Splits text nodes into citation links and glossary-term links. */
function remarkHowbook(opts: { sourceIds: Set<string>; terms: schema.Term[] }) {
  const termRe = opts.terms.length
    ? new RegExp(
        `(${opts.terms
          .map((t) => t.term)
          .filter((t) => t.length >= MIN_TERM_CHARS)
          .sort((a, b) => b.length - a.length)
          .map(escapeRe)
          .join("|")})`,
        "i",
      )
    : null;
  return () => (tree: MdNode) => {
    const used = new Set<string>();
    const walk = (node: MdNode) => {
      if (!node.children) return;
      const out: MdNode[] = [];
      for (const child of node.children) {
        if (child.type === "link" || child.type === "inlineCode" || child.type === "code" || child.type === "heading") {
          out.push(child);
          continue;
        }
        if (child.type !== "text" || !child.value) {
          walk(child);
          out.push(child);
          continue;
        }
        out.push(...splitText(child.value));
      }
      node.children = out;
    };
    const splitText = (text: string): MdNode[] => {
      const parts: MdNode[] = [];
      let last = 0;
      for (const m of text.matchAll(CITE)) {
        if (!opts.sourceIds.has(m[1]!)) continue;
        if (m.index! > last) parts.push(...splitTerms(text.slice(last, m.index)));
        parts.push({ type: "link", url: `#cite-${m[1]}`, children: [{ type: "text", value: m[1] }] });
        last = m.index! + m[0].length;
      }
      if (last < text.length) parts.push(...splitTerms(text.slice(last)));
      return parts;
    };
    const splitTerms = (text: string): MdNode[] => {
      if (!termRe) return [{ type: "text", value: text }];
      const m = termRe.exec(text);
      if (!m) return [{ type: "text", value: text }];
      const key = m[1]!.toLowerCase();
      if (used.has(key)) return [{ type: "text", value: text }];
      used.add(key);
      const parts: MdNode[] = [];
      if (m.index > 0) parts.push({ type: "text", value: text.slice(0, m.index) });
      parts.push({ type: "link", url: `#term-${encodeURIComponent(key)}`, children: [{ type: "text", value: m[1] }] });
      parts.push(...splitTerms(text.slice(m.index + m[1]!.length)));
      return parts;
    };
    walk(tree);
  };
}

/** Highlighted code; unknown languages fall back to automatic detection for short snippets. */
export function highlight(code: string, lang: string): string {
  try {
    if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    return hljs.highlightAuto(code).value;
  } catch {
    return code.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  }
}

export function Markdown({ md, className }: { md: string; className?: string }) {
  const ctx = React.useContext(MdContext);
  const plugin = React.useMemo(
    () => remarkHowbook({ sourceIds: new Set(ctx.sources.map((s) => s.id)), terms: ctx.glossary }),
    [ctx.sources, ctx.glossary],
  );
  return (
    <div className={`prose ${className ?? ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, plugin]}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith("#cite-")) return <Cite id={href.slice(6)} />;
            if (href?.startsWith("#term-")) {
              const key = decodeURIComponent(href.slice(6));
              const term = ctx.glossary.find((t) => t.term.toLowerCase() === key);
              return (
                <span className="term" tabIndex={0} data-def={term?.definition ?? ""}>
                  {children}
                </span>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          code: ({ className: cls, children }) => {
            const lang = /language-(\S+)/.exec(cls ?? "")?.[1];
            const text = String(children ?? "");
            if (!lang && !text.includes("\n")) return <code>{children}</code>;
            return <code dangerouslySetInnerHTML={{ __html: highlight(text.replace(/\n$/, ""), lang ?? "") }} />;
          },
        }}
      >
        {md}
      </ReactMarkdown>
    </div>
  );
}

/** A citation chip: the source's number, its title on hover, its page on click. */
export function Cite({ id }: { id: string }) {
  const { sources } = React.useContext(MdContext);
  const i = sources.findIndex((s) => s.id === id);
  const s = sources[i];
  if (!s) return null;
  if (s.kind === "session") return <StepCite source={s} />;
  const label = s.kind === "user" ? "yours" : String(i + 1);
  const title = [s.title, s.publisher].filter(Boolean).join(" · ");
  return s.url ? (
    <a className="cite" href={s.url} target="_blank" rel="noreferrer" title={title}>
      {label}
    </a>
  ) : (
    <span className="cite" title={`${title}${s.excerpt ? `\n\n${s.excerpt}` : ""}`}>
      {label}
    </span>
  );
}

/** A citation of one step in an agent session: its number, and on click what the agent did there. */
function StepCite({ source }: { source: schema.Source }) {
  const [open, setOpen] = React.useState(false);
  return (
    <span className="cite-wrap">
      <button className="cite step" onClick={() => setOpen((x) => !x)} title={source.title} aria-expanded={open}>
        #{source.id.slice(1)}
      </button>
      {open && (
        <>
          <span className="pop-shade" onClick={() => setOpen(false)} />
          <span className="step-pop" role="dialog" aria-label={source.title}>
            <span className="t">{source.title}</span>
            {source.excerpt && <span className="x">{source.excerpt}</span>}
          </span>
        </>
      )}
    </span>
  );
}
