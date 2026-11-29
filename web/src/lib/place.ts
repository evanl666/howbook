/** Placement of floating bars over the reader. */

/** The left and right edges of the area a bar must stay inside, in viewport pixels. */
export interface Span {
  left: number;
  right: number;
}

/**
 * Where to put the centre of a bar `width` wide so it sits over `center` but stays at least `edge`
 * inside `column`. When the column is narrower than the bar, the bar is centred on the column.
 */
export function barCenter(center: number, width: number, column: Span, edge: number): number {
  const lo = column.left + width / 2 + edge;
  const hi = column.right - width / 2 - edge;
  if (lo > hi) return (column.left + column.right) / 2;
  return Math.min(Math.max(center, lo), hi);
}
