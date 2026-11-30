/**
 * Turning a model's raw block list into checked, playable blocks: ids assigned,
 * shapes validated, scenes repaired, and repository code copied from the real file.
 */
import * as crypto from "node:crypto";
import type * as z from "zod";
import * as repoTools from "../repoTools";
import * as scene from "../../shared/scene";
import * as schema from "../../shared/schema";

/** A code block longer than this is cut, so a chapter shows a focused excerpt, not a file. */
export const MAX_CODE_LINES = 60;

export interface BlockContext {
  sourceIds: Set<string>;
  repoRoot?: string;
}

export interface NormalizedBlocks {
  blocks: schema.Block[];
  /** Problems the model must fix (a rewrite is worth it). */
  fatal: string[];
  /** Problems repaired here, kept for the log. */
  repaired: string[];
}

/** A short random id with a readable prefix. */
export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(5).toString("hex")}`;
}

/** A stable hash of a block's content, used to flag notes whose block changed. */
export function blockHash(block: schema.Block): string {
  const { id: _id, ...rest } = block;
  return crypto.createHash("sha1").update(JSON.stringify(rest)).digest("hex").slice(0, 12);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Fixes ref shapes models commonly get slightly wrong ({sourceId} without type, line numbers as strings). */
function coerceRefs(refs: unknown): unknown {
  if (!Array.isArray(refs)) return undefined;
  return refs
    .map((r) => {
      if (typeof r === "string") return { type: "source", sourceId: r };
      if (!isRecord(r)) return undefined;
      if (r.type === undefined && typeof r.sourceId === "string") return { type: "source", sourceId: r.sourceId };
      const file = r.file ?? r.path ?? r.filename;
      if ((r.type === undefined || r.type === "code") && typeof file === "string") {
        // Models also write "lines": "10-24" or "line": 12.
        const span = typeof r.lines === "string" ? /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(r.lines.trim()) : null;
        const start = Number(r.startLine ?? r.line ?? span?.[1] ?? 1);
        return { type: "code", file, startLine: start, endLine: Number(r.endLine ?? span?.[2] ?? start) };
      }
      return r;
    })
    // A ref is only a pointer: drop one that is malformed rather than reject the whole diagram for it.
    .filter((r) => schema.Ref.safeParse(r).success);
}

function coerceStep(s: unknown, i: number): unknown {
  if (!isRecord(s)) return s;
  return {
    ...s,
    id: String(s.id ?? `s${i + 1}`),
    label: s.label ?? s.title ?? s.message,
    narration: s.narration ?? s.description ?? s.label,
    refs: coerceRefs(s.refs),
    payload: s.payload === null || s.payload === "" ? undefined : typeof s.payload === "string" ? s.payload : s.payload === undefined ? undefined : JSON.stringify(s.payload),
  };
}

/** Light reshaping of a raw scene before zod sees it. */
function coerceScene(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  return {
    ...raw,
    id: String(raw.id ?? newId("scene")),
    actors: Array.isArray(raw.actors)
      ? raw.actors.map((a) => (isRecord(a) ? { ...a, id: String(a.id), label: a.label ?? a.id, refs: coerceRefs(a.refs) } : a))
      : raw.actors,
    steps: Array.isArray(raw.steps) ? raw.steps.map(coerceStep) : raw.steps,
    branches: Array.isArray(raw.branches)
      ? raw.branches.map((b) =>
          isRecord(b)
            ? {
                ...b,
                id: String(b.id ?? b.label ?? "branch"),
                rejoinAt: b.rejoinAt === null ? undefined : b.rejoinAt,
                steps: Array.isArray(b.steps) ? b.steps.map(coerceStep) : b.steps,
              }
            : b,
        )
      : undefined,
  };
}

function zodMessage(err: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return err.issues
    .slice(0, 4)
    .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

/** A markdown link reference definition ("[s1]: https://..."), which would turn a citation into a plain link. */
const LINK_DEFINITION = /^ {0,3}\[[^\]\n]+\]:\s*(<[^>]*>|\S+)(\s+("[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const FENCE = /^ {0,3}(```|~~~)/;

/**
 * Drops markdown link reference definitions outside code fences. Models add them as a
 * reference list at the end; they hide the line and make "[s1]" a link instead of a citation.
 *
 * @param md Markdown text; may be empty.
 * @returns The text without definition lines and without the blank lines they leave at the end.
 */
export function stripLinkDefinitions(md: string): string {
  let fenced = false;
  const kept = md.split("\n").filter((l) => {
    if (FENCE.test(l)) fenced = !fenced;
    return fenced || !LINK_DEFINITION.test(l);
  });
  return kept.join("\n").replace(/\s+$/, "");
}

/**
 * Validates and repairs a list of raw blocks from the model.
 *
 * @param raw - The model's `blocks` value; anything that is not an array gives no blocks and one fatal problem.
 * @param ctx - Known source ids and, for repository books, the repository root.
 * @returns Checked blocks plus fatal problems (for a repair round) and repaired ones (for the log).
 */
export function normalizeBlocks(raw: unknown, ctx: BlockContext): NormalizedBlocks {
  const out: NormalizedBlocks = { blocks: [], fatal: [], repaired: [] };
  if (!Array.isArray(raw)) {
    out.fatal.push('"blocks" must be an array of blocks');
    return out;
  }
  if (raw.length === 0) {
    out.fatal.push('"blocks" is empty');
    return out;
  }
  const fileLines = ctx.repoRoot ? (f: string) => repoTools.lineCount(ctx.repoRoot!, f) : undefined;

  raw.forEach((item, index) => {
    if (!isRecord(item)) {
      out.fatal.push(`block ${index} is not an object`);
      return;
    }
    const candidate: Record<string, unknown> = { ...item, id: newId(String(item.type ?? "b")) };
    if (item.type === "scene") candidate.scene = coerceScene(item.scene ?? item);
    if (item.type === "quiz" && typeof item.answer === "string") candidate.answer = Number(item.answer);
    if (item.type === "code" && isRecord(item.ref)) {
      candidate.ref = {
        file: item.ref.file,
        startLine: Number(item.ref.startLine ?? 1),
        endLine: Number(item.ref.endLine ?? item.ref.startLine ?? 1),
      };
    }
    const parsed = schema.Block.safeParse(candidate);
    if (!parsed.success) {
      out.fatal.push(`block ${index} (${String(item.type)}) is invalid: ${zodMessage(parsed.error)}`);
      return;
    }
    let block = parsed.data;
    if (block.type === "markdown" || block.type === "callout") {
      const md = stripLinkDefinitions(block.md);
      if (!md.trim() && block.type === "markdown") return;
      block = { ...block, md };
    }

    if (block.type === "scene") {
      const checked = scene.validateScene(block.scene, { sourceIds: ctx.sourceIds, fileLines });
      for (const issue of checked.issues) (issue.fatal ? out.fatal : out.repaired).push(issue.message);
      if (checked.issues.some((i) => i.fatal)) return;
      block = { ...block, scene: checked.scene };
    }

    if (block.type === "quiz" && block.answer >= block.options.length) {
      out.fatal.push(`quiz "${block.question.slice(0, 40)}" answer index ${block.answer} is out of range`);
      return;
    }

    if (block.type === "code" && block.ref) {
      const fixed = realCode(block, ctx.repoRoot);
      if (fixed.note) out.repaired.push(fixed.note);
      block = fixed.block;
    }
    out.blocks.push(block);
  });
  return out;
}

/** Replaces a code block's text with the real lines its ref points at, or drops a ref that points nowhere. */
function realCode(
  block: Extract<schema.Block, { type: "code" }>,
  repoRoot: string | undefined,
): { block: schema.Block; note?: string } {
  const ref = block.ref!;
  const lines = repoRoot ? repoTools.lineCount(repoRoot, ref.file) : undefined;
  if (!repoRoot || lines === undefined || ref.startLine > lines) {
    const { ref: _drop, ...rest } = block;
    return { block: rest, note: `code ref ${ref.file}:${ref.startLine} does not exist; shown as illustration` };
  }
  const start = Math.min(ref.startLine, ref.endLine);
  const end = Math.min(Math.max(ref.startLine, ref.endLine), lines, start + MAX_CODE_LINES - 1);
  const code = repoTools.readLines(repoRoot, ref.file, start, end);
  return { block: { ...block, code, ref: { file: ref.file, startLine: start, endLine: end } } };
}

/**
 * Checks one raw scene the way chapter scenes are checked.
 *
 * @param raw - The model's scene object.
 * @param sourceIds - Source ids its steps may cite.
 * @param repoRoot - For code books, the folder code refs must point into.
 */
export function checkScene(raw: unknown, sourceIds: Set<string>, repoRoot?: string): { scene?: schema.Scene; fatal: string[] } {
  const n = normalizeBlocks([{ type: "scene", scene: raw }], { sourceIds, repoRoot });
  const block = n.blocks[0];
  return { scene: block?.type === "scene" ? block.scene : undefined, fatal: n.fatal };
}

/** Field problems named in a shape error; more than this many say little more. */
const MAX_SHAPE_ISSUES = 4;

/**
 * Why a reply does not have the expected shape, naming the fields at fault (e.g.
 * `takeaway: expected string, received array`), so the repair round can fix exactly those.
 *
 * @param shape The expected shape, as shown to the model.
 * @param error The validation error; with no issues only the shape is named.
 */
export function shapeProblem(shape: string, error: z.ZodError): string {
  const issues = error.issues.slice(0, MAX_SHAPE_ISSUES).map((i) => `${i.path.length ? i.path.join(".") : "(reply)"}: ${i.message}`);
  return `reply must be ${shape}${issues.length ? ` (${issues.join("; ")})` : ""}`;
}
