/**
 * Scene geometry: where actors sit and which path each step's packet travels,
 * for the sequence layout (lifelines and rows) and the flow layout (a layered
 * graph). The live player (SVG) and the GIF renderer (canvas) share it.
 */
import * as schema from "./schema";

/** Drawing width; the SVG scales to its container, so this only sets proportions. */
export const STAGE_WIDTH = 960;
const PAD_X = 28;
/** Room for the actor header (icon + name + state chip). */
export const SEQ_HEADER_H = 106;
/** Vertical space per step in a sequence: room for a label above the arrow. */
const SEQ_ROW_H = 50;
const SEQ_TOP_GAP = 12;
const SEQ_BOTTOM = 26;
/** Self-calls loop out this far to the right of the lifeline. */
const SELF_LOOP_W = 34;
const SELF_LOOP_H = 22;
/** How many actor columns a self-step's label may span. */
const SELF_LABEL_COLS = 1.6;

const FLOW_NODE_W = 150;
const FLOW_NODE_H = 54;
/** Vertical spacing between nodes in one column of a flow, room for a state chip under each. */
const FLOW_ROW_H = 112;
const FLOW_PAD_Y = 46;
/** How far two opposite edges between the same nodes bow apart, so both stay visible. */
const FLOW_BOW = 34;

export interface Point {
  x: number;
  y: number;
}

export interface ActorBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StepGeometry {
  id: string;
  /** SVG path data of the arrow. */
  d: string;
  /** Packet position at 0 ≤ t ≤ 1 along the arrow. */
  at: (t: number) => Point;
  /** Where the step's label is drawn. */
  label: Point;
  /** Width available for the label text. */
  labelWidth: number;
  /** How the label text aligns to `label.x`. */
  labelAnchor: "start" | "middle" | "end";
  self: boolean;
}

export interface Geometry {
  layout: "sequence" | "flow";
  width: number;
  height: number;
  actors: Map<string, ActorBox>;
  steps: StepGeometry[];
  /** Sequence only: lifeline x per actor. */
  lifelines?: { id: string; x: number; y1: number; y2: number }[];
}

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** A point on a polyline at fraction t of its total length. */
function alongPolyline(points: Point[], t: number): Point {
  const lens = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  let left = Math.min(1, Math.max(0, t)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i]! || i === lens.length - 1) return lerp(points[i]!, points[i + 1]!, lens[i]! ? Math.min(1, left / lens[i]!) : 1);
    left -= lens[i]!;
  }
  return points[points.length - 1]!;
}

/**
 * Lays out a scene for the given path of steps.
 *
 * @param scene - The scene (its actors and layout).
 * @param steps - The steps of the path being played (see `pathSteps`); may be empty.
 */
export function layout(scene: schema.Scene, steps: schema.Step[]): Geometry {
  return scene.layout === "flow" ? flowLayout(scene, steps) : sequenceLayout(scene, steps);
}

function sequenceLayout(scene: schema.Scene, steps: schema.Step[]): Geometry {
  const n = Math.max(1, scene.actors.length);
  const colW = (STAGE_WIDTH - PAD_X * 2) / n;
  const actors = new Map<string, ActorBox>();
  scene.actors.forEach((a, i) => {
    const cx = PAD_X + colW * (i + 0.5);
    const w = Math.min(colW - 10, 150);
    actors.set(a.id, { id: a.id, x: cx - w / 2, y: 12, w, h: 60 });
  });
  const cx = (id: string) => {
    const b = actors.get(id);
    return b ? b.x + b.w / 2 : PAD_X;
  };
  const height = SEQ_HEADER_H + SEQ_TOP_GAP + steps.length * SEQ_ROW_H + SEQ_BOTTOM;
  const geo: StepGeometry[] = steps.map((s, i) => {
    const y = SEQ_HEADER_H + SEQ_TOP_GAP + i * SEQ_ROW_H + SEQ_ROW_H * 0.55;
    const x1 = cx(s.from);
    const x2 = cx(s.to);
    if (s.from === s.to) {
      // A self-step owns its row, so its label may cross a lifeline or two (they sit under the label's halo).
      // Loop out to the right, unless the label would run off the stage (the last actors).
      const wanted = Math.max(colW * SELF_LABEL_COLS - SELF_LOOP_W - 16, 90);
      const left = x1 + SELF_LOOP_W + 8 + wanted > STAGE_WIDTH - PAD_X / 2;
      const side = left ? -1 : 1;
      const pts = [
        { x: x1, y: y - SELF_LOOP_H / 2 },
        { x: x1 + side * SELF_LOOP_W, y: y - SELF_LOOP_H / 2 },
        { x: x1 + side * SELF_LOOP_W, y: y + SELF_LOOP_H / 2 },
        { x: x1 + side * 2, y: y + SELF_LOOP_H / 2 },
      ];
      return {
        id: s.id,
        d: `M${pts[0]!.x},${pts[0]!.y} H${pts[1]!.x} V${pts[2]!.y} H${pts[3]!.x}`,
        at: (t) => alongPolyline(pts, t),
        label: { x: x1 + side * (SELF_LOOP_W + 8), y: y + 4 },
        labelWidth: wanted,
        labelAnchor: left ? "end" : "start",
        self: true,
      };
    }
    // Arrows stop short of the lifeline so the head stays visible.
    const dir = Math.sign(x2 - x1);
    const a = { x: x1 + dir * 3, y };
    const b = { x: x2 - dir * 5, y };
    return {
      id: s.id,
      d: `M${a.x},${a.y} L${b.x},${b.y}`,
      at: (t) => lerp(a, b, t),
      label: { x: (x1 + x2) / 2, y: y - 9 },
      labelWidth: Math.abs(x2 - x1) - 12,
      labelAnchor: "middle",
      self: false,
    };
  });
  return {
    layout: "sequence",
    width: STAGE_WIDTH,
    height,
    actors,
    steps: geo,
    lifelines: scene.actors.map((a) => ({ id: a.id, x: cx(a.id), y1: 12 + 60, y2: height - 10 })),
  };
}

/**
 * Columns for a flow: an actor's column is one more than the actor that first
 * sent something to it, in the order the steps play. Unreached actors go first.
 */
export function flowRanks(scene: schema.Scene, steps: schema.Step[]): Map<string, number> {
  const rank = new Map<string, number>();
  const order = steps.length ? steps : scene.steps;
  if (order[0]) rank.set(order[0].from, 0);
  for (const s of order) {
    if (!rank.has(s.from)) rank.set(s.from, 0);
    if (!rank.has(s.to)) rank.set(s.to, rank.get(s.from)! + 1);
  }
  for (const a of scene.actors) if (!rank.has(a.id)) rank.set(a.id, 0);
  return rank;
}

function borderPoint(box: ActorBox, toward: Point): Point {
  const c = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const sx = dx ? box.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy ? box.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

function flowLayout(scene: schema.Scene, steps: schema.Step[]): Geometry {
  // Ranks come from the whole scene so the nodes do not jump when the path changes.
  const rank = flowRanks(scene, scene.steps.length ? [...scene.steps, ...(scene.branches ?? []).flatMap((b) => b.steps)] : steps);
  const cols = Math.max(...rank.values()) + 1;
  const byCol: string[][] = Array.from({ length: cols }, () => []);
  for (const a of scene.actors) byCol[rank.get(a.id)!]!.push(a.id);
  const tallest = Math.max(...byCol.map((c) => c.length));
  const height = FLOW_PAD_Y * 2 + tallest * FLOW_ROW_H - (FLOW_ROW_H - FLOW_NODE_H) + 30;
  const colW = (STAGE_WIDTH - PAD_X * 2) / cols;
  const w = Math.min(FLOW_NODE_W, colW - 28);
  const actors = new Map<string, ActorBox>();
  byCol.forEach((ids, c) => {
    const colH = ids.length * FLOW_ROW_H - (FLOW_ROW_H - FLOW_NODE_H);
    const top = (height - 30 - colH) / 2;
    ids.forEach((id, r) => {
      actors.set(id, { id, x: PAD_X + colW * (c + 0.5) - w / 2, y: top + r * FLOW_ROW_H, w, h: FLOW_NODE_H });
    });
  });
  const pairs = new Set(steps.map((s) => `${s.from}>${s.to}`));
  const geo: StepGeometry[] = steps.map((s) => {
    const A = actors.get(s.from)!;
    const B = actors.get(s.to)!;
    if (s.from === s.to) {
      const top = { x: A.x + A.w / 2, y: A.y };
      const p0 = { x: top.x - 14, y: top.y };
      const c1 = { x: top.x - 30, y: top.y - 44 };
      const c2 = { x: top.x + 30, y: top.y - 44 };
      const p3 = { x: top.x + 14, y: top.y };
      const at = (t: number): Point => {
        const u = 1 - t;
        return {
          x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
          y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
        };
      };
      return { id: s.id, d: `M${p0.x},${p0.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${p3.x},${p3.y}`, at, label: { x: top.x, y: top.y - 40 }, labelWidth: 160, labelAnchor: "middle", self: true };
    }
    const ca = { x: A.x + A.w / 2, y: A.y + A.h / 2 };
    const cb = { x: B.x + B.w / 2, y: B.y + B.h / 2 };
    const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1;
    const normal = { x: -(cb.y - ca.y) / len, y: (cb.x - ca.x) / len };
    const bow = pairs.has(`${s.to}>${s.from}`) ? FLOW_BOW : 0;
    const mid = { x: (ca.x + cb.x) / 2 + normal.x * bow, y: (ca.y + cb.y) / 2 + normal.y * bow };
    const p0 = borderPoint(A, mid);
    const p2end = borderPoint(B, mid);
    // Stop a little short of the box so the arrow head is not hidden under it.
    const back = Math.hypot(p2end.x - mid.x, p2end.y - mid.y) || 1;
    const p2 = { x: p2end.x - ((p2end.x - mid.x) / back) * 4, y: p2end.y - ((p2end.y - mid.y) / back) * 4 };
    const ctrl = { x: 2 * mid.x - (p0.x + p2.x) / 2, y: 2 * mid.y - (p0.y + p2.y) / 2 };
    const at = (t: number): Point => {
      const u = 1 - t;
      return { x: u * u * p0.x + 2 * u * t * ctrl.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * ctrl.y + t * t * p2.y };
    };
    return {
      id: s.id,
      d: `M${p0.x},${p0.y} Q${ctrl.x},${ctrl.y} ${p2.x},${p2.y}`,
      at,
      label: { x: mid.x, y: mid.y - 8 },
      labelWidth: Math.max(len - w, 110),
      labelAnchor: "middle",
      self: false,
    };
  });
  return { layout: "flow", width: STAGE_WIDTH, height, actors, steps: geo };
}

/** Rough text width in px for the stage font, used to clip labels without measuring. */
export function approxTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fontSize : /[A-Z0-9mw]/.test(ch) ? fontSize * 0.62 : fontSize * 0.52;
  return w;
}

/** Clips text to fit a width, with an ellipsis. Empty text stays empty. */
export function fitText(text: string, width: number, fontSize: number): string {
  if (approxTextWidth(text, fontSize) <= width) return text;
  let out = "";
  for (const ch of text) {
    if (approxTextWidth(`${out}${ch}…`, fontSize) > width) break;
    out += ch;
  }
  return out ? `${out}…` : "";
}

/**
 * The latest state text per actor after the first `count` steps have played.
 *
 * @returns actor id → text; empty when nothing changed yet.
 */
export function stateAfter(steps: schema.Step[], count: number): Map<string, string> {
  const state = new Map<string, string>();
  for (const s of steps.slice(0, count)) for (const c of s.state ?? []) state.set(c.actor, c.text);
  return state;
}
