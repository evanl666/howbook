/**
 * Judges what a request asks for. "How does X work" deserves one diagram first;
 * "how to design X, step by step, with research" deserves a whole book right away.
 * The reader's own words also say who they are ("for a beginner"), how much they want
 * ("no more than 3 chapters"), whether they want code, and what to focus on.
 *
 * These rules are plain patterns, so the answer is instant and predictable. A model call
 * (`intentPrompt`) refines it when the book starts; these patterns are its fallback.
 */
import type * as schema from "../../shared/schema";

/** broad: write the whole book now; narrow: start with one diagram. */
export type Scope = "broad" | "narrow";

export interface ScopeJudgement {
  scope: Scope;
  /** The reader asked to be walked through it in order ("step by step", "walk me through"). */
  stepByStep: boolean;
  /** The phrase that decided it, for the progress line; empty when narrow by default. */
  cue: string;
}

/** Everything the request's wording says about the book the reader wants. */
export interface Intent extends ScopeJudgement {
  /** A whole book now, even when it is not broad (e.g. "a short intro in 3 chapters"). */
  book: boolean;
  /** The level the request names, if any. */
  level?: schema.Level;
  /** The chapter count asked for ("3 chapters", "no more than 4"), if any. */
  chapters?: number;
  /** "short", "brief", "just the essentials": fewer, shorter chapters. */
  short: boolean;
  /** The reader asked for code. */
  code: boolean;
  /** What to emphasise, in the reader's words; empty when not said. */
  focus: string;
}

/** The fewest and most chapters a reader can ask for; outside this the number is not a chapter count. */
export const MIN_CHAPTERS = 1;
export const MAX_CHAPTERS = 12;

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

const BEGINNER_CUES: RegExp[] = [
  /\b(for\s+(a|an)\s+(complete\s+|total\s+|absolute\s+)?(beginner|newbie|novice|non-?technical\s+\w+)|for\s+beginners|i'?m\s+(new\s+to|a\s+beginner)|eli5|explain\s+like\s+i'?m\s+(five|5)|no\s+(prior\s+)?background)\b/i,
  /新手|小白|零基础|没有基础|没基础|初学者|通俗易懂|入门级/,
];

const EXPERT_CUES: RegExp[] = [
  /\b(for\s+(an?\s+)?experts?|expert\s+(audience|level|reader)|advanced\s+(audience|reader|level)|i'?m\s+an?\s+(senior\s+|staff\s+|principal\s+)?[\w-]+(\s+[\w-]+)?\s+(engineer|developer|researcher|scientist|hacker))\b/i,
  /专家|资深|面向高级|我是.{0,8}(工程师|开发者|研究员)/,
];

const SHORT_CUES: RegExp[] = [/\b(short|brief|concise|just\s+the\s+(essentials|basics|key\s+ideas)|tl;?dr|quick\s+(intro|introduction|overview|primer))\b/i, /简短|简要|简单介绍|快速了解|概览|速览/];

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const CHINESE_NUMBERS: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const CHAPTER_COUNT = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(short\s+)?chapters?\b/i;
const CHAPTER_COUNT_ZH = /(\d{1,2}|[一两二三四五六七八九十])\s*(个)?(章|个章节|篇)/;

const CODE_CUES: RegExp[] = [
  /\b(with|include|including|show\s+(me\s+)?|plus|and)\s+(the\s+|some\s+|working\s+|real\s+|runnable\s+)?(code|code\s+samples?|code\s+examples?|implementation)\b/i,
  /\b(implement|code\s+it|write\s+the\s+code)\b/i,
  /带代码|附代码|代码示例|示例代码|附上代码|写代码|给出代码|用代码/,
];

const FOCUS_CUES: RegExp[] = [
  /\b(?:focus(?:ing)?\s+on|especially(?:\s+on)?|in\s+particular|with\s+(?:an\s+)?emphasis\s+on|mainly\s+on|concentrat(?:e|ing)\s+on)\s+([^.?!;\n]{3,160})/i,
  /(?:重点(?:讲|放在|关注|是)?|尤其是|特别是|主要讲|侧重)[:：]?\s*([^。？！；\n]{2,80})/,
];

const hit = (text: string, list: RegExp[]): string => list.map((r) => r.exec(text)?.[0]).find(Boolean) ?? "";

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
  const step = hit(text, STEP_CUES);
  if (step) return { scope: "broad", stepByStep: true, cue: step.trim() };
  const broad = hit(text, BROAD_CUES);
  if (broad) return { scope: "broad", stepByStep: false, cue: broad.trim() };
  const research = hit(text, RESEARCH_CUES);
  if (research && !hit(text, NARROW_OPENERS)) return { scope: "broad", stepByStep: false, cue: research.trim() };
  return { scope: "narrow", stepByStep: false, cue: "" };
}

/**
 * The chapter count a request asks for.
 *
 * @param request What the reader typed.
 * @returns The number when it is between MIN_CHAPTERS and MAX_CHAPTERS; undefined otherwise.
 */
export function chaptersAsked(request: string): number | undefined {
  const en = CHAPTER_COUNT.exec(request);
  const zh = en ? undefined : CHAPTER_COUNT_ZH.exec(request);
  const word = (en?.[1] ?? zh?.[1])?.toLowerCase();
  if (!word) return undefined;
  const n = /^\d+$/.test(word) ? Number(word) : (NUMBER_WORDS[word] ?? CHINESE_NUMBERS[word]);
  return n !== undefined && n >= MIN_CHAPTERS && n <= MAX_CHAPTERS ? n : undefined;
}

/**
 * Reads everything a request's wording says: scope, level, length, code and focus.
 *
 * @param request What the reader typed; any language. Empty text asks for nothing.
 * @returns The judgement. `book` is true when the wording asks for more than one diagram:
 *   a broad request, a chapter count, a focus, or a short or code-backed take on a subject.
 *   A stated level alone does not make a book: it changes how the diagram is told.
 */
export function readIntent(request: string): Intent {
  const text = request.trim();
  const judged = judge(text);
  const level: schema.Level | undefined = hit(text, BEGINNER_CUES) ? "beginner" : hit(text, EXPERT_CUES) ? "expert" : undefined;
  const chapters = chaptersAsked(text);
  const short = Boolean(hit(text, SHORT_CUES));
  const code = Boolean(hit(text, CODE_CUES));
  const focusMatch = FOCUS_CUES.map((r) => r.exec(text)).find(Boolean);
  const focus = focusMatch?.[1]?.trim().replace(/[,，、\s]+$/, "") ?? "";
  // One mechanism ("how does X work") stays a diagram even when short or with code; a subject asked
  // for in a given shape (a short intro, with code, focused on X) is a book.
  const mechanism = Boolean(hit(text, NARROW_OPENERS));
  const book = judged.scope === "broad" || chapters !== undefined || focus !== "" || (!mechanism && Boolean(text) && (short || code));
  return { ...judged, book, level, chapters, short, code, focus };
}
