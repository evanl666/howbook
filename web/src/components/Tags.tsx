/** Tags a reader puts on a book, a chapter or a note: chips with ×, and a small box to add one. */
import * as React from "react";
import * as tagLib from "../../../src/shared/tags";
import * as toastLib from "../lib/toast";
import { Icon } from "./Icon";

/**
 * A row of tag chips that can be added to and removed. Enter (or a comma) adds
 * what was typed, Backspace in an empty box removes the last tag, Esc closes.
 * `onChange` gets the whole new list; a failure is shown and the list stays.
 */
export function TagEditor(props: {
  tags: string[];
  label: string;
  onChange: (tags: string[]) => Promise<unknown>;
  /** Opens with the box ready to type (used when the row was just revealed). */
  open?: boolean;
  onClose?: () => void;
  compact?: boolean;
}) {
  const toast = toastLib.useToast();
  const [adding, setAdding] = React.useState(Boolean(props.open));
  const [text, setText] = React.useState("");
  React.useEffect(() => {
    if (props.open) setAdding(true);
  }, [props.open]);
  const save = (next: string[]) => props.onChange(tagLib.cleanTags(next)).catch((e: Error) => toast(e.message));
  const close = () => {
    setAdding(false);
    setText("");
    props.onClose?.();
  };
  const add = () => {
    const tag = tagLib.normalizeTag(text);
    setText("");
    if (!tag || props.tags.includes(tag)) return;
    if (props.tags.length >= tagLib.MAX_TAGS) return toast(`Up to ${tagLib.MAX_TAGS} tags.`);
    void save([...props.tags, tag]);
  };
  return (
    <div className={`tags${props.compact ? " compact" : ""}`} role="group" aria-label={props.label}>
      {props.tags.map((t) => (
        <span key={t} className="tag">
          #{t}
          <button className="tag-x" onClick={() => void save(props.tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`} title="Remove">
            <Icon name="x" size={10} />
          </button>
        </span>
      ))}
      {adding ? (
        <input
          className="tag-input"
          value={text}
          autoFocus
          placeholder="tag"
          aria-label={props.label}
          maxLength={tagLib.MAX_TAG_CHARS + 1}
          onChange={(e) => setText(e.target.value.replace(/,/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            } else if (e.key === "Escape") close();
            else if (e.key === "Backspace" && !text && props.tags.length) void save(props.tags.slice(0, -1));
          }}
          onBlur={() => {
            if (text.trim()) add();
            close();
          }}
        />
      ) : (
        <button className="tag-add" onClick={() => setAdding(true)} aria-label={props.label} title={props.label}>
          <Icon name="tag" size={11} />
          {props.tags.length ? "" : "Tag"}
        </button>
      )}
    </div>
  );
}
