/**
 * Judges how much a request asks for. "How does X work" deserves one diagram first;
 * "how to design X, step by step, with research" deserves a whole book right away.
 * The rules are plain patterns, so the choice is instant and predictable, and the
 * reader can still grow a quick answer into a book.
 */

/** broad: write the whole book now; narrow: start with one diagram. */
export type Scope = "broad" | "narrow";

export interface ScopeJudgement {
  scope: Scope;
  /** The reader asked to be walked through it in order ("step by step", "walk me through"). */
  stepByStep: boolean;
  /** The phrase that decided it, for the progress line; empty when narrow by default. */
  cue: string;
}

/** Asking to be led through in order. */
const STEP_CUES: RegExp[] = [
  /\bstep[\s-]+by[\s-]+step\b/i,
  /\bwalk\s+(me\s+|us\s+)?through\b/i,
  /\bguide\s+me\b/i,
  /一步一步|一步步|逐步|手把手|分步/,
];

/** Asking for a whole subject, not one mechanism. */
const BROAD_CUES: RegExp[] = [
  /\bteach\s+me\b/i,
  /\bfrom\s+scratch\b/i,
  /\bfrom\s+zero\b/i,
  /\b(in[\s-]depth|deep[\s-]dive|comprehensive|complete\s+guide|full\s+guide|everything\s+(about|you\s+need))\b/i,
  /\bhow\s+(to|do\s+i|do\s+we|should\s+i|should\s+we|would\s+you|can\s+i|could\s+i)\s+(design|build|architect|implement|create|set\s+up|scale|run|operate|ship|make)\b/i,
  /\b(design|architect|build)(ing)?\s+(an?\s+|the\s+)?([\w-]+\s+){0,4}(system|platform|architecture|infrastructure|service|pipeline|stack)\b/i,
  /\b(enterprise|production)[\s-](grade|level|ready|scale)\b/i,
  /教我|从零|从头|系统(地|的)?(学习|讲|介绍)|全面|深入(讲|介绍|学习|研究)|详细(讲解|介绍|教程)|完整(指南|教程)/,
  /(如何|怎么|怎样)(设计|搭建|构建|实现|架构|落地|做一个|建一个)/,
  /(企业级|生产级)/,
];

/** Asking for research; broad unless the question is about one mechanism. */
const RESEARCH_CUES: RegExp[] = [/\b(do\s+(some|the)\s+research|research\s+(it|this|and)|survey)\b/i, /(调研|研究一下|查资料|搜资料)/];

/** "How does X work" and friends: one mechanism, one diagram. */
const NARROW_OPENERS: RegExp[] = [
  /^\s*(how\s+(does|do|is|are|did)|what\s+(happens|is|are)|why\s+(does|do|is|are)|explain\s+how)\b/i,
  /(是怎么|如何)(工作|运作|运行)的?|是什么|发生了什么|为什么/,
];

/**
 * Judges a request's scope from its wording.
 *
 * @param request What the reader typed; any language. Empty text is narrow.
 * @returns broad when it asks to design or build something, to be taught a subject, or to be
 *   walked through step by step; narrow otherwise (one mechanism, a short question).
 */
export function judge(request: string): ScopeJudgement {
  const text = request.trim();
  if (!text) return { scope: "narrow", stepByStep: false, cue: "" };
  const hit = (list: RegExp[]) => list.map((r) => r.exec(text)?.[0]).find(Boolean) ?? "";
  const step = hit(STEP_CUES);
  if (step) return { scope: "broad", stepByStep: true, cue: step.trim() };
  const broad = hit(BROAD_CUES);
  if (broad) return { scope: "broad", stepByStep: false, cue: broad.trim() };
  const research = hit(RESEARCH_CUES);
  if (research && !hit(NARROW_OPENERS)) return { scope: "broad", stepByStep: false, cue: research.trim() };
  return { scope: "narrow", stepByStep: false, cue: "" };
}
