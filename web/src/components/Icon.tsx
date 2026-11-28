import * as React from "react";
import * as icons from "../../../src/shared/icons";

/** A Lucide icon by its HowBook name (see `src/shared/icons.ts`); unknown names draw nothing. */
export function Icon({ name, size, className, title }: { name: string; size?: number; className?: string; title?: string }) {
  const node = icons.ICONS[name];
  if (!node) return null;
  return (
    <svg
      className={`i ${className ?? ""}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
    >
      {title && <title>{title}</title>}
      {node.map(([tag, attrs], i) => React.createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}
