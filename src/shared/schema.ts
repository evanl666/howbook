/**
 * The HowBook data model: a book is chapters of blocks, and a scene block is a
 * playable, step-by-step diagram. The server and the web app share these schemas.
 */
import * as z from "zod";

/** Longest short label on an actor or an arrow, so it fits on the stage. */
export const MAX_LABEL_CHARS = 48;
/** Longest payload shown on a moving packet; longer text is clipped. */
export const MAX_PAYLOAD_CHARS = 160;
/** A scene with more actors than this stops being readable at book width. */
export const MAX_ACTORS = 10;
/** More steps than this in one path reads as a log, not an explanation. */
export const MAX_STEPS = 28;
/** At least two actors, otherwise nothing can travel anywhere. */
export const MIN_ACTORS = 2;

export const ActorKind = z.enum([
  "user",
  "browser",
  "client",
  "mobile",
  "server",
  "gateway",
  "service",
  "function",
  "database",
  "cache",
  "queue",
  "storage",
  "external",
  "auth",
  "worker",
  "model",
  "concept",
]);
export type ActorKind = z.infer<typeof ActorKind>;

export const StepKind = z.enum(["request", "response", "event", "async", "internal", "error"]);
export type StepKind = z.infer<typeof StepKind>;

/** A pointer from a claim to where it comes from: a cited source or real code lines. */
export const Ref = z.discriminatedUnion("type", [
  z.object({ type: z.literal("source"), sourceId: z.string() }),
  z.object({
    type: z.literal("code"),
    file: z.string(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
]);
export type Ref = z.infer<typeof Ref>;

export const Actor = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: ActorKind.catch("service"),
  note: z.string().optional(),
  refs: z.array(Ref).optional(),
});
export type Actor = z.infer<typeof Actor>;

export const StateChange = z.object({ actor: z.string(), text: z.string() });
export type StateChange = z.infer<typeof StateChange>;

export const Step = z.object({
  id: z.string().min(1),
  from: z.string(),
  to: z.string(),
  label: z.string().min(1),
  payload: z.string().optional(),
  narration: z.string().min(1),
  kind: StepKind.catch("request"),
  state: z.array(StateChange).optional(),
  refs: z.array(Ref).optional(),
  /** True when nothing in the sources or code backs this step directly. */
  inferred: z.boolean().optional(),
});
export type Step = z.infer<typeof Step>;

/** An alternative path: the main path up to forkAfter, these steps, then main again from rejoinAt. */
export const Branch = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  forkAfter: z.string(),
  rejoinAt: z.string().optional(),
  steps: z.array(Step).min(1),
});
export type Branch = z.infer<typeof Branch>;

export const Scene = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  caption: z.string().optional(),
  layout: z.enum(["sequence", "flow"]).catch("sequence"),
  actors: z.array(Actor),
  steps: z.array(Step),
  branches: z.array(Branch).optional(),
});
export type Scene = z.infer<typeof Scene>;

export const CodeRef = z.object({
  file: z.string(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
});
export type CodeRef = z.infer<typeof CodeRef>;

export const Block = z.discriminatedUnion("type", [
  z.object({ id: z.string(), type: z.literal("markdown"), md: z.string() }),
  z.object({ id: z.string(), type: z.literal("scene"), scene: Scene }),
  z.object({
    id: z.string(),
    type: z.literal("callout"),
    tone: z.enum(["insight", "warning", "tip", "story"]).catch("insight"),
    title: z.string().optional(),
    md: z.string(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("code"),
    lang: z.string().default(""),
    code: z.string(),
    caption: z.string().optional(),
    ref: CodeRef.optional(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("quiz"),
    question: z.string(),
    options: z.array(z.string()).min(2),
    answer: z.number().int().nonnegative(),
    explanation: z.string(),
  }),
]);
export type Block = z.infer<typeof Block>;
export type BlockType = Block["type"];

export const Source = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().optional(),
  publisher: z.string().optional(),
  excerpt: z.string().optional(),
  kind: z.enum(["web", "user", "code", "commit", "session"]).catch("web"),
});
export type Source = z.infer<typeof Source>;

export const Term = z.object({ term: z.string(), definition: z.string() });
export type Term = z.infer<typeof Term>;

export const ChapterStatus = z.enum(["pending", "writing", "done", "error"]);

export const Tags = z.array(z.string()).default([]);

export const Chapter = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string().optional(),
  summary: z.string().optional(),
  /** The research plan for this chapter (points, scenes, files), kept so a failed chapter can be rewritten. */
  plan: z.string().optional(),
  status: ChapterStatus,
  error: z.string().optional(),
  blocks: z.array(Block),
  /** "lead": the opening diagram and its short explanation, shown big above the chapters. */
  kind: z.enum(["lead"]).optional(),
  /** The reader's tags; rewrites and undo leave them as they are. */
  tags: Tags,
});
export type Chapter = z.infer<typeof Chapter>;

export const Anchor = z.object({
  chapterId: z.string(),
  blockId: z.string().optional(),
  stepId: z.string().optional(),
  quote: z.string().optional(),
});
export type Anchor = z.infer<typeof Anchor>;

export const NoteKind = z.enum(["highlight", "note", "later", "card"]);
export type NoteKind = z.infer<typeof NoteKind>;

export const Note = z.object({
  id: z.string(),
  anchor: Anchor,
  kind: NoteKind,
  text: z.string().default(""),
  /** Hash of the anchored block when the note was made; a different hash means the book changed under it. */
  blockHash: z.string().optional(),
  done: z.boolean().optional(),
  createdAt: z.string(),
  /** Spaced-review schedule for cards. */
  reviewDue: z.string().optional(),
  reviewInterval: z.number().optional(),
  /** A recall question and its short answer the model wrote for a card. */
  front: z.string().optional(),
  back: z.string().optional(),
  tags: Tags,
});
export type Note = z.infer<typeof Note>;

export const AskAction = z.enum(["custom", "simpler", "example", "draw", "deeper", "why"]);
export type AskAction = z.infer<typeof AskAction>;

export const Thread = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  anchor: Anchor,
  question: z.string(),
  action: AskAction,
  status: z.enum(["thinking", "done", "error"]),
  answer: z.array(Block),
  followUps: z.array(z.string()).default([]),
  error: z.string().optional(),
  mergedAt: z.string().optional(),
  createdAt: z.string(),
});
export type Thread = z.infer<typeof Thread>;

/** How the reader asked to change one part: replace it (expand, simpler, fix, custom) or add after it (example, diagram). */
export const RefineAction = z.enum(["expand", "simpler", "example", "diagram", "fix", "custom"]);
export type RefineAction = z.infer<typeof RefineAction>;

/** A chapter as it was before a change, so every change can be undone. */
export const Version = z.object({
  id: z.string(),
  at: z.string(),
  /** What the change was, e.g. "Simpler: How a token is checked". */
  label: z.string(),
  chapterId: z.string(),
  title: z.string(),
  blocks: z.array(Block),
  /** What the model said it changed, shown with Undo. */
  summary: z.string().optional(),
  /**
   * For a change to one part: the blocks it replaced, the ids of the blocks it
   * left, a hash of those, and the block before them. Undo then puts back only
   * this part, leaving later changes elsewhere in the chapter alone.
   */
  change: z
    .object({
      removed: z.array(Block),
      added: z.array(z.string()),
      addedHash: z.string(),
      afterId: z.string().nullable(),
    })
    .optional(),
  /** This entry undid an earlier change; going back to it is a redo. */
  undid: z.boolean().optional(),
});
export type Version = z.infer<typeof Version>;

/** What was asked of a change, kept so a failed or interrupted change can be tried again. */
export const RevisingRequest = z.object({
  kind: z.enum(["block", "chapter"]),
  action: RefineAction.optional(),
  instruction: z.string().optional(),
  quote: z.string().optional(),
  stepId: z.string().optional(),
  provider: z.string().optional(),
});
export type RevisingRequest = z.infer<typeof RevisingRequest>;

/** A part of the book a model is changing right now. */
export const Revising = z.object({
  chapterId: z.string(),
  blockId: z.string().optional(),
  label: z.string(),
  at: z.string(),
  error: z.string().optional(),
  request: RevisingRequest.optional(),
});
export type Revising = z.infer<typeof Revising>;

export const FlowOrigin = z.enum(["ai", "mermaid", "har", "otel", "json"]);
export type FlowOrigin = z.infer<typeof FlowOrigin>;

/** topic: a question; text: pasted material; repo: a code folder; session: a coding-agent session; diagram: imported Mermaid or a trace. */
/** One line of "what it is doing now". A "Reading <url>" line gets the page's title once it is fetched. */
export const ProgressLine = z.object({ at: z.string(), text: z.string(), title: z.string().optional() });
export type ProgressLine = z.infer<typeof ProgressLine>;

export const BookMode = z.enum(["topic", "repo", "text", "session", "diagram"]);
export type BookMode = z.infer<typeof BookMode>;

export const Level = z.enum(["beginner", "intermediate", "expert"]);
export type Level = z.infer<typeof Level>;

export const BookStatus = z.enum(["researching", "writing", "ready", "error"]);

export const AgentKind = z.enum(["claude", "codex", "copilot"]);
export type AgentKind = z.infer<typeof AgentKind>;

/** The coding-agent session a walkthrough is about. */
export const SessionRef = z.object({
  agent: AgentKind,
  id: z.string(),
  file: z.string(),
  cwd: z.string().default(""),
  title: z.string(),
  startedAt: z.string().default(""),
  steps: z.number().int().nonnegative(),
  filesWritten: z.array(z.string()).default([]),
});
export type SessionRef = z.infer<typeof SessionRef>;

/** A session as the picker lists it. */
export interface SessionListItem {
  agent: AgentKind;
  id: string;
  file: string;
  cwd: string;
  title: string;
  startedAt: string;
  updatedAt: string;
  steps: number;
  more?: boolean;
  bytes: number;
}

/** A book's share link: a secret gist on the reader's GitHub, read by the hosted viewer. */
export const Published = z.object({
  gistId: z.string(),
  owner: z.string(),
  /** The link to give out: the viewer, with the gist named after "#". */
  url: z.string(),
  gistUrl: z.string(),
  at: z.string(),
  includes: z.object({ notes: z.boolean(), tags: z.boolean(), threads: z.boolean(), excerpts: z.boolean() }),
});
export type Published = z.infer<typeof Published>;

export const Book = z.object({
  id: z.string(),
  schemaVersion: z.literal(1),
  title: z.string(),
  subtitle: z.string().default(""),
  mode: BookMode,
  prompt: z.string(),
  level: Level,
  knows: z.string().default(""),
  language: z.string().default("auto"),
  length: z.enum(["short", "standard", "deep"]).default("standard"),
  /** Whether the model was allowed to research the web. */
  web: z.boolean().default(true),
  /** Text the reader pasted (text mode), kept whole for rewrites and follow-ups. */
  material: z.string().optional(),
  provider: z.string(),
  /** quick: only the lead diagram so far; full: a book of chapters (grown from quick, or made whole). */
  depth: z.enum(["quick", "full"]).default("full"),
  /** A broad request ("how to design X") written as a whole book at once, with deeper chapters. */
  broad: z.boolean().optional(),
  /** A guide the reader follows in order: each chapter is one step that builds on the last. */
  guide: z.boolean().optional(),
  /** The level was read from the request ("for a beginner"), not picked by the reader. */
  levelAuto: z.boolean().optional(),
  /** What the request's wording asks of the book, kept so every stage honours it. */
  asks: z
    .object({
      /** The chapter count asked for ("no more than 3 chapters"). */
      chapters: z.number().int().positive().optional(),
      /** "short", "just the essentials". */
      short: z.boolean().optional(),
      /** The reader wants code in the chapters. */
      code: z.boolean().optional(),
      /** What to emphasise, in the reader's words. */
      focus: z.string().optional(),
    })
    .optional(),
  /** The plan's fixed facts (running example, names, versions, decisions) every chapter keeps to. */
  bible: z.string().optional(),
  /** For diagram mode: what the diagram was imported from. */
  origin: FlowOrigin.optional(),
  session: SessionRef.optional(),
  repo: z.object({ root: z.string(), name: z.string(), head: z.string().optional() }).optional(),
  status: BookStatus,
  progress: z.array(ProgressLine).default([]),
  error: z.string().optional(),
  sources: z.array(Source).default([]),
  glossary: z.array(Term).default([]),
  chapters: z.array(Chapter).default([]),
  notes: z.array(Note).default([]),
  threads: z.array(Thread).default([]),
  /** The reader's tags for the whole book. */
  tags: Tags,
  /** The reader renamed the book: growing it keeps their title. */
  titleByReader: z.boolean().optional(),
  /** A quick model call already named the book: later stages keep the title so it does not jump around. */
  titleSettled: z.boolean().optional(),
  /** What a "text" book was made from, for its label: pasted text, a link or a PDF. */
  materialKind: z.enum(["text", "link", "pdf"]).optional(),
  /** Blocks the reader marked as good: chapter rewrites keep them word for word. */
  kept: z.array(z.string()).default([]),
  /** Earlier versions of changed chapters, newest last. */
  versions: z.array(Version).default([]),
  revising: z.array(Revising).default([]),
  costUsd: z.number().default(0),
  /** Set while the book has a share link; unpublishing clears it. */
  published: Published.optional(),
  /** A copy imported from someone's shared file or link. */
  imported: z.object({ at: z.string(), link: z.string().optional() }).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Book = z.infer<typeof Book>;

/** What the library lists without loading every chapter. */
export type BookSummary = Pick<
  Book,
  "id" | "title" | "subtitle" | "mode" | "status" | "createdAt" | "updatedAt" | "level" | "depth"
> & {
  agent?: AgentKind;
  chapterCount: number;
  sceneCount: number;
  noteCount: number;
  laterCount: number;
  /** The book's own tags. */
  tags: string[];
  /** Tags on its chapters and notes, for filtering the library. */
  innerTags: string[];
};

/** Server-sent progress while a book or an answer is generated. */
export type ProgressEvent =
  | { type: "progress"; text: string }
  | { type: "book"; book: Book }
  | { type: "done" }
  | { type: "error"; message: string };


/** A Flow: one playable scene on its own, made from a question, a Mermaid diagram or a real trace. */
export const Flow = z.object({
  id: z.string(),
  schemaVersion: z.literal(1),
  origin: FlowOrigin,
  prompt: z.string().default(""),
  title: z.string(),
  /** A short markdown introduction shown above the stage. */
  intro: z.string().default(""),
  status: z.enum(["working", "ready", "error"]),
  error: z.string().optional(),
  progress: z.array(ProgressLine).default([]),
  scene: Scene.optional(),
  sources: z.array(Source).default([]),
  level: Level.default("intermediate"),
  language: z.string().default("auto"),
  provider: z.string().default(""),
  costUsd: z.number().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Flow = z.infer<typeof Flow>;
