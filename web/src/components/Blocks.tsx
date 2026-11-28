/**
 * Renders one block of a book: prose, a playable scene, a callout, real code,
 * or a quiz. The book page, answers in the margin and the exported viewer all
 * use it.
 */
import * as React from "react";
import type * as schema from "../../../src/shared/schema";
import { Icon } from "./Icon";
import { highlight, Markdown } from "./Markdown";
import { ScenePlayer, type ShareAction } from "./ScenePlayer";

export interface BlockHandlers {
  onAskStep?: (block: schema.Block, step: schema.Step) => void;
  onOpenCode?: (ref: { file: string; startLine: number; endLine: number }) => void;
  onToast?: (text: string) => void;
  share?: ShareAction[];
}

const CALLOUT_ICON: Record<string, string> = { insight: "kind:concept", warning: "kind:auth", tip: "kind:model", story: "book" };
const CALLOUT_TITLE: Record<string, string> = { insight: "Key idea", warning: "Watch out", tip: "Tip", story: "Story" };

export function BlockView({ block, compact, handlers }: { block: schema.Block; compact?: boolean; handlers?: BlockHandlers }) {
  switch (block.type) {
    case "markdown":
      return <Markdown md={block.md} />;
    case "scene":
      return (
        <ScenePlayer
          scene={block.scene}
          compact={compact}
          onAskStep={handlers?.onAskStep ? (s) => handlers.onAskStep!(block, s) : undefined}
          onOpenCode={handlers?.onOpenCode}
          onToast={handlers?.onToast}
          share={handlers?.share}
        />
      );
    case "callout":
      return (
        <div className={`callout ${block.tone}`}>
          <div className="ic">
            <Icon name={CALLOUT_ICON[block.tone] ?? "kind:concept"} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="ct">{block.title || CALLOUT_TITLE[block.tone]}</div>
            <Markdown md={block.md} />
          </div>
        </div>
      );
    case "code":
      return <CodeBlock block={block} onOpen={handlers?.onOpenCode} />;
    case "quiz":
      return <Quiz block={block} />;
  }
}

function CodeBlock({ block, onOpen }: { block: Extract<schema.Block, { type: "code" }>; onOpen?: BlockHandlers["onOpenCode"] }) {
  const html = React.useMemo(() => highlight(block.code, block.lang), [block.code, block.lang]);
  const lines = html.split("\n");
  const first = block.ref?.startLine ?? 1;
  const [copied, setCopied] = React.useState(false);
  return (
    <div className="code-block">
      <div className="code-head">
        <Icon name={block.ref ? "file" : "code"} size={14} />
        <span className="file">{block.ref ? `${block.ref.file}:${block.ref.startLine}–${block.ref.endLine}` : block.lang || "code"}</span>
        <span className="spacer" />
        <button
          className="icon"
          title="Copy"
          aria-label="Copy code"
          onClick={() => {
            void navigator.clipboard.writeText(block.code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          <Icon name={copied ? "check" : "copy"} />
        </button>
        {block.ref && onOpen && (
          <button className="text" onClick={() => onOpen(block.ref!)}>
            Open file
            <Icon name="link" size={13} />
          </button>
        )}
      </div>
      <pre>
        <code>
          {lines.map((l, i) => (
            <span className="line" key={i}>
              <span className="ln">{first + i}</span>
              <span dangerouslySetInnerHTML={{ __html: l || " " }} />
            </span>
          ))}
        </code>
      </pre>
      {block.caption && <div className="caption">{block.caption}</div>}
    </div>
  );
}

function Quiz({ block }: { block: Extract<schema.Block, { type: "quiz" }> }) {
  const [picked, setPicked] = React.useState<number | null>(null);
  const answered = picked !== null;
  return (
    <div className="quiz">
      <div className="q-kicker">
        <Icon name="brain" size={14} />
        Check yourself
      </div>
      <div className="q">{block.question}</div>
      <div className="opts">
        {block.options.map((o, i) => (
          <button
            key={i}
            disabled={answered}
            className={answered ? (i === block.answer ? "right" : i === picked ? "wrong" : "") : ""}
            onClick={() => setPicked(i)}
          >
            {answered && i === block.answer && <Icon name="check" size={14} />}
            {answered && i === picked && i !== block.answer && <Icon name="x" size={14} />}
            {o}
          </button>
        ))}
      </div>
      {answered && (
        <div className="expl">
          <Markdown md={`${picked === block.answer ? "**Right.** " : "**Not quite.** "}${block.explanation}`} />
          <button className="text" style={{ marginLeft: -8 }} onClick={() => setPicked(null)}>
            <Icon name="refresh" size={13} />
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
