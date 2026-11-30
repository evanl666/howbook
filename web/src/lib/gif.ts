/**
 * Animated GIF of a scene, drawn on a canvas from the same geometry the player
 * uses, so a diagram can be dropped into a chat, a README or a slide.
 */
import * as gifenc from "gifenc";
import * as icons from "../../../src/shared/icons";
import * as geometry from "../../../src/shared/layout";
import * as look from "../../../src/shared/look";
import * as sceneLib from "../../../src/shared/scene";
import type * as schema from "../../../src/shared/schema";

const C = {
  bg: "#fcfcfb",
  stage: "#ffffff",
  grid: "#efefec",
  side: "#f5f5f3",
  text: "#1c1c1e",
  soft: "#46464b",
  muted: "#626267",
  line: "#e7e7e4",
  card: "#ffffff",
  accentSoft: "#eaf0fd",
  amber: "#925600",
  amberSoft: "#fbf3e2",
};
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
const TITLE_H = 58;
/** Three narration lines end near 94px; the rest keeps "made with HowBook" clear of them. */
const CAPTION_H = 122;
/** A packet's trip is this many frames; more is smoother but makes the file bigger. */
const TRAVEL_FRAMES = 9;
const FRAME_MS = 60;
/** Pauses on each step are shorter than in the player: a GIF loops, people re-watch, and it has to move within the first few seconds of a README or a post. */
const GIF_DWELL_FACTOR = 0.55;
const MIN_HOLD_MS = 1500;
const MAX_HOLD_MS = 3800;
const INTRO_MS = 1000;
const END_MS = 2600;
/** Taller stages than this are scaled down so the GIF stays a sensible size. */
const MAX_STAGE_H = 860;

/** A file name made from a title, safe on every system. */
export function fileSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "howbook"
  );
}

/** Narration as plain text: no markdown marks or citation tags. */
export function plain(md: string): string {
  return md
    .replace(/\[[a-z]{1,2}\d{1,3}\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function drawIcon(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, size: number, color: string): void {
  const node = icons.ICONS[name];
  if (!node) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [tag, a] of node) {
    const n = (k: string) => Number(a[k] ?? 0);
    ctx.beginPath();
    if (tag === "path") ctx.stroke(new Path2D(a.d));
    else if (tag === "circle") (ctx.arc(n("cx"), n("cy"), n("r"), 0, Math.PI * 2), ctx.stroke());
    else if (tag === "ellipse") (ctx.ellipse(n("cx"), n("cy"), n("rx"), n("ry"), 0, 0, Math.PI * 2), ctx.stroke());
    else if (tag === "rect") (ctx.roundRect(n("x"), n("y"), n("width"), n("height"), n("rx")), ctx.stroke());
    else if (tag === "line") (ctx.moveTo(n("x1"), n("y1")), ctx.lineTo(n("x2"), n("y2")), ctx.stroke());
    else if (tag === "polyline" || tag === "polygon") {
      const pts = (a.points ?? "").trim().split(/[\s,]+/).map(Number);
      for (let i = 0; i + 1 < pts.length; i += 2) (i ? ctx.lineTo(pts[i]!, pts[i + 1]!) : ctx.moveTo(pts[i]!, pts[i + 1]!));
      if (tag === "polygon") ctx.closePath();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function arrowHead(ctx: CanvasRenderingContext2D, g: geometry.StepGeometry, color: string): void {
  const end = g.at(1);
  const before = g.at(0.96);
  const angle = Math.atan2(end.y - before.y, end.x - before.x);
  ctx.save();
  ctx.translate(end.x, end.y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(2, 0);
  ctx.lineTo(-8, -4.5);
  ctx.lineTo(-8, 4.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  // Split on spaces for Latin text and between characters for CJK.
  const tokens = text.match(/[\u2e80-\u9fff\uff00-\uffef]|[^\s\u2e80-\u9fff\uff00-\uffef]+\s*|\s+/g) ?? [];
  let line = "";
  for (const tok of tokens) {
    if (ctx.measureText(line + tok).width > width && line) {
      lines.push(line.trimEnd());
      line = tok.trimStart();
      if (lines.length === maxLines) break;
    } else line += tok;
  }
  if (lines.length < maxLines && line) lines.push(line.trimEnd());
  if (lines.length === maxLines && tokens.join("").length > lines.join(" ").length + 2) {
    let last = lines[maxLines - 1]!;
    while (last && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

interface Frame {
  cur: number;
  t: number;
  travelling: boolean;
}

function drawFrame(ctx: CanvasRenderingContext2D, scene: schema.Scene, steps: schema.Step[], geo: geometry.Geometry, f: Frame, stageScale: number): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const stageH = geo.height * stageScale;
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = C.text;
  ctx.font = `600 20px ${FONT}`;
  ctx.fillText(geometry.fitText(scene.title, W - 200, 20), 28, 37);
  ctx.fillStyle = C.muted;
  ctx.font = `500 13px ${FONT}`;
  ctx.textAlign = "right";
  ctx.fillText(f.cur >= 0 ? `${f.cur + 1} / ${steps.length}` : `${steps.length} steps`, W - 28, 37);
  ctx.textAlign = "left";

  ctx.save();
  ctx.translate(0, TITLE_H);
  ctx.fillStyle = C.stage;
  ctx.fillRect(0, 0, W, stageH);
  ctx.fillStyle = C.grid;
  for (let y = 9; y < stageH; y += 18) for (let x = 9; x < W; x += 18) ctx.fillRect(x, y, 1.2, 1.2);
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, W - 1, stageH - 1);
  ctx.scale(stageScale, stageScale);

  const step = steps[f.cur];
  const state = geometry.stateAfter(steps, f.travelling ? f.cur : f.cur + 1);

  if (geo.layout === "sequence") {
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 1.5;
    for (const l of geo.lifelines ?? []) (ctx.beginPath(), ctx.moveTo(l.x, l.y1), ctx.lineTo(l.x, l.y2), ctx.stroke());
    ctx.setLineDash([]);
    const row = geo.steps[f.cur];
    if (row) {
      ctx.fillStyle = C.accentSoft;
      ctx.fillRect(0, row.at(0).y - 26, geo.width, 46);
    }
  }

  steps.forEach((s, i) => {
    const g = geo.steps[i];
    if (!g) return;
    const isCur = i === f.cur;
    const past = i < f.cur;
    const color = isCur ? look.KIND_HEX[s.kind] : s.kind === "error" && past ? look.KIND_HEX.error : C.muted;
    ctx.globalAlpha = isCur ? 1 : past ? 0.55 : 0.13;
    ctx.strokeStyle = color;
    ctx.lineWidth = isCur ? 2.2 : 1.5;
    ctx.setLineDash(look.KIND_DASH[s.kind]);
    ctx.stroke(new Path2D(g.d));
    ctx.setLineDash([]);
    arrowHead(ctx, g, color);
    if (geo.layout === "sequence" || isCur) {
      ctx.font = `${isCur ? 600 : 500} 12px ${FONT}`;
      ctx.textAlign = g.labelAnchor === "start" ? "left" : g.labelAnchor === "end" ? "right" : "center";
      const label = geometry.fitText(s.label, g.labelWidth, 12);
      ctx.lineWidth = 4;
      ctx.strokeStyle = C.stage;
      ctx.lineJoin = "round";
      ctx.strokeText(label, g.label.x, g.label.y);
      ctx.fillStyle = isCur ? C.text : C.soft;
      ctx.fillText(label, g.label.x, g.label.y);
      ctx.textAlign = "left";
    }
    if (geo.layout === "sequence") {
      ctx.globalAlpha = 1;
      ctx.fillStyle = C.muted;
      ctx.font = `${isCur ? 700 : 400} 10.5px ${FONT}`;
      ctx.fillText(String(i + 1), 10, g.at(0).y + 4);
    }
    ctx.globalAlpha = 1;
  });

  for (const a of scene.actors) {
    const box = geo.actors.get(a.id);
    if (!box) continue;
    const active = step && (step.from === a.id || step.to === a.id) ? look.KIND_HEX[step.kind] : null;
    ctx.fillStyle = C.card;
    ctx.strokeStyle = active ?? C.line;
    ctx.lineWidth = active ? 2 : 1;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, 12);
    ctx.fill();
    ctx.stroke();
    if (step && !f.travelling && step.to === a.id) {
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.roundRect(box.x - 4, box.y - 4, box.w + 8, box.h + 8, 15);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = C.text;
    if (geo.layout === "flow") {
      drawIcon(ctx, look.actorIcon(a.kind), box.x + 12, box.y + (box.h - 20) / 2, 20, active ?? C.soft);
      ctx.font = `600 13px ${FONT}`;
      ctx.fillText(geometry.fitText(a.label, box.w - 48, 13), box.x + 40, box.y + box.h / 2 + 4.5);
    } else {
      drawIcon(ctx, look.actorIcon(a.kind), box.x + box.w / 2 - 10, box.y + 9, 20, active ?? C.soft);
      ctx.font = `600 12.5px ${FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(geometry.fitText(a.label, box.w - 12, 12.5), box.x + box.w / 2, box.y + 47);
      ctx.textAlign = "left";
    }
    const st = state.get(a.id);
    if (st) {
      const maxW = Math.max(box.w + 24, 110);
      const label = geometry.fitText(st, maxW - 16, 11);
      const w = Math.min(maxW, geometry.approxTextWidth(label, 11) + 18);
      const cx = box.x + box.w / 2;
      ctx.fillStyle = C.amberSoft;
      ctx.beginPath();
      ctx.roundRect(cx - w / 2, box.y + box.h + 7, w, 20, 10);
      ctx.fill();
      ctx.fillStyle = C.amber;
      ctx.font = `500 11px ${FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(label, cx, box.y + box.h + 21);
      ctx.textAlign = "left";
    }
  }

  if (step && f.travelling) {
    const g = geo.steps[f.cur];
    if (g) {
      const p = g.at(look.ease(f.t));
      ctx.fillStyle = look.KIND_HEX[step.kind];
      ctx.globalAlpha = 0.16;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = C.stage;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  ctx.restore();

  const top = TITLE_H + stageH;
  ctx.fillStyle = C.side;
  ctx.fillRect(0, top, W, H - top);
  if (step) {
    const from = scene.actors.find((a) => a.id === step.from)?.label ?? "";
    const to = scene.actors.find((a) => a.id === step.to)?.label ?? "";
    ctx.fillStyle = look.KIND_HEX[step.kind];
    ctx.font = `600 12px ${FONT}`;
    ctx.fillText(look.KIND_LABEL[step.kind].toUpperCase(), 28, top + 26);
    const kw = ctx.measureText(look.KIND_LABEL[step.kind].toUpperCase()).width;
    ctx.fillStyle = C.text;
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText(geometry.fitText(`${from}${step.from !== step.to ? ` → ${to}` : ""}: ${step.label}`, W - kw - 80, 15), 28 + kw + 10, top + 27);
    ctx.fillStyle = C.soft;
    ctx.font = `14px ${FONT}`;
    wrap(ctx, plain(step.narration), W - 56, 3).forEach((line, i) => ctx.fillText(line, 28, top + 50 + i * 20));
  } else {
    ctx.fillStyle = C.soft;
    ctx.font = `14px ${FONT}`;
    ctx.fillText(scene.caption ? geometry.fitText(scene.caption, W - 56, 14) : `${steps.length} steps between ${scene.actors.length} parts.`, 28, top + 30);
  }
  ctx.fillStyle = C.muted;
  ctx.font = `500 11px ${FONT}`;
  ctx.textAlign = "right";
  ctx.fillText("made with HowBook", W - 16, H - 10);
  ctx.textAlign = "left";
}

/**
 * Renders one path of a scene as a looping GIF.
 *
 * @param scene - The scene to draw.
 * @param pathId - Which path to play (`"main"` or a branch id).
 * @param onProgress - Called with 0..1 while frames are encoded.
 * @returns The GIF file.
 */
export async function sceneGif(scene: schema.Scene, pathId: string, onProgress?: (p: number) => void): Promise<Blob> {
  const steps = sceneLib.pathSteps(scene, pathId);
  if (!steps.length) throw new Error("This path has no steps.");
  const geo = geometry.layout(scene, steps);
  const stageScale = Math.min(1, MAX_STAGE_H / geo.height);
  const canvas = document.createElement("canvas");
  canvas.width = geo.width;
  canvas.height = Math.round(TITLE_H + geo.height * stageScale + CAPTION_H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser cannot draw to a canvas.");

  // One palette for every frame: the last frame plus every step color, so colors never flicker.
  drawFrame(ctx, scene, steps, geo, { cur: steps.length - 1, t: 1, travelling: false }, stageScale);
  Object.values(look.KIND_HEX).forEach((hex, i) => {
    ctx.fillStyle = hex;
    ctx.fillRect(i * 12, 0, 12, 6);
    ctx.globalAlpha = 0.16;
    ctx.fillRect(i * 12, 6, 12, 6);
    ctx.globalAlpha = 1;
  });
  const palette = gifenc.quantize(ctx.getImageData(0, 0, canvas.width, canvas.height).data, 256);

  const frames: { f: Frame; delay: number }[] = [{ f: { cur: -1, t: 0, travelling: false }, delay: INTRO_MS }];
  steps.forEach((s, i) => {
    for (let k = 1; k <= TRAVEL_FRAMES; k++) frames.push({ f: { cur: i, t: k / TRAVEL_FRAMES, travelling: k < TRAVEL_FRAMES }, delay: FRAME_MS });
    const hold = Math.min(MAX_HOLD_MS, Math.max(MIN_HOLD_MS, look.dwellMs(s) * GIF_DWELL_FACTOR));
    frames[frames.length - 1]!.delay = i === steps.length - 1 ? END_MS : hold;
  });

  const enc = gifenc.GIFEncoder();
  for (let i = 0; i < frames.length; i++) {
    const { f, delay } = frames[i]!;
    drawFrame(ctx, scene, steps, geo, f, stageScale);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    enc.writeFrame(gifenc.applyPalette(data, palette), canvas.width, canvas.height, { palette: i === 0 ? palette : undefined, delay });
    if (i % 4 === 0) {
      onProgress?.(i / frames.length);
      await new Promise((r) => setTimeout(r));
    }
  }
  enc.finish();
  return new Blob([enc.bytes() as BlobPart], { type: "image/gif" });
}
