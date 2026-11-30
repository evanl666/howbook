/**
 * Scene logic shared by the player and the validator: which steps play on a
 * path, and how to repair a scene a model wrote before anyone sees it.
 */
import * as schema from "./schema";

export const MAIN_PATH = "main";

/**
 * The ordered steps that play on one path of a scene.
 *
 * @param scene - The scene to play.
 * @param pathId - `"main"` or the id of one of the scene's branches.
 * @returns The main steps for `"main"` or an unknown id; for a branch, the main
 *   steps up to and including `forkAfter`, the branch steps, then the main steps
 *   from `rejoinAt` on (none when `rejoinAt` is unset). An empty scene gives `[]`.
 */
export function pathSteps(scene: schema.Scene, pathId: string): schema.Step[] {
  const branch = scene.branches?.find((b) => b.id === pathId);
  if (!branch) return scene.steps;
  const forkIndex = scene.steps.findIndex((s) => s.id === branch.forkAfter);
  const head = forkIndex >= 0 ? scene.steps.slice(0, forkIndex + 1) : [];
  const rejoinIndex = branch.rejoinAt ? scene.steps.findIndex((s) => s.id === branch.rejoinAt) : -1;
  const tail = rejoinIndex >= 0 ? scene.steps.slice(rejoinIndex) : [];
  return [...head, ...branch.steps, ...tail];
}

/** Every path id of a scene, main first. */
export function pathIds(scene: schema.Scene): string[] {
  return [MAIN_PATH, ...(scene.branches ?? []).map((b) => b.id)];
}

/** One problem found in a model-written scene; `fatal` ones need the model to rewrite it. */
export interface Issue {
  fatal: boolean;
  message: string;
}

/** What the validator knows about the world the scene describes. */
export interface ValidationContext {
  /** Ids of the book's sources; refs to anything else are dropped. */
  sourceIds: Set<string>;
  /** Line count of a repository file, or undefined when the file does not exist. */
  fileLines?: (file: string) => number | undefined;
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Clips a payload too long to show at a field boundary (", "), so the reader sees whole fields
 * and an ellipsis instead of a word cut in half; plain clipping when it has no such boundary.
 */
export function clipPayload(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 3);
  const at = cut.lastIndexOf(", ");
  return at >= max / 2 ? `${cut.slice(0, at)}, …` : clip(t, max);
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "x"
  );
}

/** Keeps only refs that point at a real source or at real lines of a real file. */
function checkRefs(refs: schema.Ref[] | undefined, ctx: ValidationContext): { kept: schema.Ref[]; dropped: number } {
  const kept: schema.Ref[] = [];
  let dropped = 0;
  for (const ref of refs ?? []) {
    if (ref.type === "source") {
      if (ctx.sourceIds.has(ref.sourceId)) kept.push(ref);
      else dropped++;
      continue;
    }
    const lines = ctx.fileLines?.(ref.file);
    if (lines === undefined || ref.startLine > lines) {
      dropped++;
      continue;
    }
    const start = Math.min(ref.startLine, ref.endLine);
    const end = Math.min(Math.max(ref.startLine, ref.endLine), lines);
    kept.push({ ...ref, startLine: start, endLine: end });
  }
  return { kept, dropped };
}

/**
 * Checks a scene and repairs what can be repaired without the model.
 *
 * Repairs: clips long labels and payloads, de-duplicates ids, drops refs that
 * point nowhere and marks such steps `inferred`, drops branches whose fork or
 * rejoin step does not exist. Fatal issues (unknown actors on a step, too few
 * actors, no steps, too many steps) mean the scene must be rewritten.
 *
 * @param input - A scene as parsed from the model.
 * @param ctx - Known source ids and repository files.
 * @returns The repaired scene and every issue found, fatal ones included.
 */
export function validateScene(
  input: schema.Scene,
  ctx: ValidationContext,
): { scene: schema.Scene; issues: Issue[] } {
  const issues: Issue[] = [];
  const actorIds = new Set<string>();
  const actors: schema.Actor[] = [];
  for (const actor of input.actors) {
    if (actorIds.has(actor.id)) {
      issues.push({ fatal: false, message: `duplicate actor id "${actor.id}" removed` });
      continue;
    }
    actorIds.add(actor.id);
    const refs = checkRefs(actor.refs, ctx).kept;
    actors.push({ ...actor, label: clip(actor.label, schema.MAX_LABEL_CHARS), refs: refs.length ? refs : undefined });
  }
  if (actors.length < schema.MIN_ACTORS) {
    issues.push({ fatal: true, message: `scene "${input.title}" needs at least ${schema.MIN_ACTORS} actors` });
  }
  if (actors.length > schema.MAX_ACTORS) {
    issues.push({
      fatal: true,
      message: `scene "${input.title}" has ${actors.length} actors; keep it to ${schema.MAX_ACTORS} or fewer by merging minor ones`,
    });
  }

  const stepIds = new Set<string>();
  const fixStep = (step: schema.Step, where: string): schema.Step => {
    let id = step.id;
    while (stepIds.has(id)) id = `${step.id}-${stepIds.size}`;
    stepIds.add(id);
    for (const end of [step.from, step.to]) {
      if (!actorIds.has(end)) {
        issues.push({
          fatal: true,
          message: `${where} step "${step.id}" uses unknown actor "${end}"; actors are: ${[...actorIds].join(", ")}`,
        });
      }
    }
    for (const change of step.state ?? []) {
      if (!actorIds.has(change.actor)) {
        issues.push({ fatal: false, message: `state change on unknown actor "${change.actor}" removed` });
      }
    }
    const { kept, dropped } = checkRefs(step.refs, ctx);
    const inferred = step.inferred === true || (dropped > 0 && kept.length === 0);
    if (dropped > 0) issues.push({ fatal: false, message: `${dropped} unverifiable ref(s) on step "${step.id}" dropped` });
    return {
      ...step,
      id,
      label: clip(step.label, schema.MAX_LABEL_CHARS),
      payload: step.payload ? clipPayload(step.payload, schema.MAX_PAYLOAD_CHARS) : undefined,
      state: step.state?.filter((c) => actorIds.has(c.actor)),
      refs: kept.length ? kept : undefined,
      inferred: inferred || undefined,
    };
  };

  const steps = input.steps.map((s) => fixStep(s, "main"));
  if (steps.length === 0) issues.push({ fatal: true, message: `scene "${input.title}" has no steps` });
  if (steps.length > schema.MAX_STEPS) {
    issues.push({
      fatal: true,
      message: `scene "${input.title}" has ${steps.length} steps; keep each path to ${schema.MAX_STEPS} or fewer`,
    });
  }

  const mainIds = new Set(steps.map((s) => s.id));
  const branchIds = new Set<string>([MAIN_PATH]);
  const branches: schema.Branch[] = [];
  for (const branch of input.branches ?? []) {
    if (!mainIds.has(branch.forkAfter)) {
      issues.push({ fatal: false, message: `branch "${branch.label}" forks after unknown step "${branch.forkAfter}"; removed` });
      continue;
    }
    let rejoinAt = branch.rejoinAt;
    if (rejoinAt !== undefined) {
      const fork = steps.findIndex((s) => s.id === branch.forkAfter);
      const rejoin = steps.findIndex((s) => s.id === rejoinAt);
      if (rejoin <= fork) {
        issues.push({ fatal: false, message: `branch "${branch.label}" rejoins at an invalid step; it now ends instead` });
        rejoinAt = undefined;
      }
    }
    let id = slug(branch.id || branch.label);
    while (branchIds.has(id)) id = `${id}-2`;
    branchIds.add(id);
    branches.push({
      ...branch,
      id,
      label: clip(branch.label, schema.MAX_LABEL_CHARS),
      rejoinAt,
      steps: branch.steps.map((s) => fixStep(s, `branch "${branch.label}"`)),
    });
  }

  return {
    scene: { ...input, actors, steps, branches: branches.length ? branches : undefined },
    issues,
  };
}
