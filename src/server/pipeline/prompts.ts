/**
 * Prompts. The quality of a book is mostly decided here, so the rules for good
 * explanations and good scenes are spelled out for the model in detail.
 */
import * as schema from "../../shared/schema";

export type Length = "short" | "standard" | "deep";

/** Chapters per book length: short is a quick read, deep is a weekend. */
export const CHAPTERS_BY_LENGTH: Record<Length, string> = {
  short: "3",
  standard: "5 to 6",
  deep: "8 to 10",
};

/** A broad request ("how to design X") needs room for every layer a practitioner decides on. */
export const BROAD_CHAPTERS_BY_LENGTH: Record<Length, string> = {
  short: "4 to 5",
  standard: "7 to 8",
  deep: "9 to 11",
};

/**
 * How many chapters to plan for a book.
 *
 * @param asked The count the reader asked for; it wins over length and breadth.
 */
export function chapterCount(length: Length, broad?: boolean, asked?: number): string {
  if (asked) return `exactly ${asked}`;
  return (broad ? BROAD_CHAPTERS_BY_LENGTH : CHAPTERS_BY_LENGTH)[length];
}

/**
 * Web pages a chapter may read beyond the book's sources. Chapters that scored well read up to
 * about this many; the ones that read 15 to 40 (checking every version again) ran past the call
 * time limit without getting better.
 */
export const CHAPTER_READ_PAGES = 8;

/**
 * Lines of code a chapter shows. Writing time follows the reply's length: the Go chapters that
 * finished in time showed 60 to 500 lines, the test chapter that showed 889 ran past the call
 * time limit, and a reader takes in a few hundred lines of a chapter, not a whole suite.
 */
export const CHAPTER_CODE_LINES = 250;

/** How long a chapter is when its last try ran out of time: about half a normal one, so the retry finishes. */
export const SHORTER_CHAPTER_WORDS = 1000;
export const SHORTER_CHAPTER_CODE_LINES = 120;

/** Planning rules every book shares: one home for each idea, fixed facts, the reader's own path in. */
export const PLAN_RULES = `PLANNING RULES:
- Plan from the reader's vantage point: start where they meet the thing in practice (for DNS, the app and the resolver on their own machine), then go inward and deeper.
- Chapters do not overlap. Each topic, worked example, scenario, test or failure case belongs to exactly ONE chapter: list it in that chapter's "examples". Other chapters may refer back to it but never re-tell it. The same holds for a concept or caveat the reader must understand (why a port binds to 127.0.0.1, what a reload does): one chapter explains it, in its points.
- An introduction or "just the essentials" book first teaches the subject's core parts and how they fit together (for Raft: the roles, terms, leader election, log replication, the safety rule), then at most the one or two edge cases that matter most. It never opens in the middle of a corner case.
- The book keeps one story. The opening diagram's example continues through the chapters, each chapter taking it one step further. A chapter that needs another scenario changes one thing from the main story and says which; it never starts a new, incompatible history. The story illustrates the subject: it never narrows what the book covers, and a book about the reader's material uses the material's own examples and cases first.
- Anchor the book in the real world: plan where it names the real tools, products and projects, shows how the reader can observe it themselves (a real command and what its output looks like), and gives real magnitudes (sizes, timings, costs, counts) from sources.
- Fix the book's facts once in "bible": the running example (the people, service names, domains, IPs, ports, paths, ids), versions, the language and module system of any code, and the decisions the book takes (e.g. "nginx runs in a container", "Linux 6.12"). Short "key: value" lines. Every chapter keeps to them, so pick realistic values that will work for the whole book, and check that its numbers agree with each other (a threshold counts within the population it is taken over, parts add up to their totals).
- When the book builds code or config files the reader keeps, the bible also fixes its files, one line each: "file <path>: chapter N[; chapter M adds <what>]; <the types and functions it exports, with their signatures, or for a config the services, ports and paths it sets>". Also fix the names every chapter shares: error codes, status codes, environment variables, routes. Chapters are written at the same time, so this is how they agree on each other's code.
- Plan for where the reader is. A request in Chinese most likely comes from mainland China: wherever the book depends on it, plan for what works differently there (ICP filing for sites on mainland servers, mirrors for Docker Hub, npm or PyPI, services that are blocked).`;

/** The plan's extra JSON fields, shared by every research prompt. */
const PLAN_JSON_EXTRAS = `"bible": "key: value lines, one per fixed fact (see PLANNING RULES)",`;
const CHAPTER_JSON_EXTRAS = `"examples":["the worked examples, scenarios or tests this chapter owns"]`;

/** Planning rules for a broad request: a practitioner's book, not an overview. */
function broadPlanRules(guide?: boolean): string {
  return `
THIS IS A BROAD REQUEST. The reader wants a real book they can build from, not an overview. Plan for depth:
- ${guide ? 'It is a STEP-BY-STEP GUIDE: every chapter is one step the reader follows in order, titled "Step N: <what you do>" (e.g. "Step 3: Give agents tools safely"). Each step builds on what the previous steps put in place, and says what exists at the end of it. When the reader asks how to design something (a system, a platform, an architecture) rather than to set up one thing, the steps are design steps that together cover the whole system, each a decision with its options; the running example is one organisation with several use cases, never one feature\'s code path.' : "Order the chapters so each builds on the previous ones, like the parts of a good engineering book."}
- The book covers the whole breadth of what was asked, not one use case of it. For a system, first list its major parts and concerns (for an enterprise agent platform: several agents and use cases on a shared runtime, a model gateway and routing, the tool/agent registry and gateway, identity and permissions, memory and retrieval, evaluation, observability, cost, governance and team ownership) and give each a home in the outline. A running example illustrates them; it never narrows the book to itself.
- Cover every layer a practitioner has to decide on for this subject, each in its own chapter (for a system: requirements and the reference architecture, then each major subsystem, then security, testing/evaluation, operations and observability, rollout). Do not merge several layers into one vague chapter.
- The book opens with a one-diagram overview the reader already sees, so the first chapter must not be only a high-level overview: make it concrete from the start (requirements, constraints, the reference architecture with real components).
- For each chapter give 4 to 6 points that are concrete: named components, real products or open-source projects, decisions with their options, numbers and limits, failure modes. Not generic headings like "best practices".
- Every chapter plans at least one scene of something moving through the system (a request, a tool call, a token, an event).
${guide ? "- The steps end where the reader's goal is reached. Extras they did not ask for (load testing, blue-green deploys, backups, alternative stacks) go in at most one short final \"Next steps\" chapter, or are left out.\n- One running example goes through every step (the same app, names, paths and versions, fixed in the bible): each step changes it, and the next step starts from exactly what the last one left.\n" : ""}- Research more widely for this: 12 to 20 sources, including engineering blogs and docs from teams that built this for real.`;
}

const LEVEL_TEXT: Record<schema.Level, string> = {
  beginner:
    "a beginner: assume no background, define every term the first time in plain words, lean on everyday analogies, and give every big number an everyday comparison (\"15 trillion tokens, about 100 million books\"); keep formulas and jargon out unless you explain them",
  intermediate: "a working practitioner: skip the basics they surely know, focus on mechanisms and why",
  expert: "an expert: be dense and precise, cover internals, trade-offs and edge cases",
};

/** Common English words; a Latin-script request with one of these is taken as English. */
const ENGLISH_WORDS = /\b(the|how|what|why|does|do|is|are|and|of|to|in|work|works|when|happens)\b/i;

/**
 * Guesses the language of the reader's own words from its script, so "auto"
 * never depends on the model's guess (which can drift to the user's system locale).
 *
 * @returns A language name for the prompt, or undefined when the text gives no clear signal (empty, code, other Latin languages).
 */
export function detectLanguage(text: string): string | undefined {
  if (/[\u3040-\u30ff]/.test(text)) return "Japanese";
  if (/[\uac00-\ud7af]/.test(text)) return "Korean";
  if (/[\u4e00-\u9fff]/.test(text)) return /[們這說個為麼當時會來對從]/.test(text) ? "Traditional Chinese" : "Simplified Chinese";
  if (/[\u0400-\u04ff]/.test(text)) return "Russian";
  if (ENGLISH_WORDS.test(text)) return "English";
  return undefined;
}

/** Turns "auto" into a concrete language from the reader's words, when they make it clear. */
export function resolveLanguage(language: string | undefined, sample: string): string {
  if (language && language !== "auto") return language;
  return detectLanguage(sample) ?? "auto";
}

/** What the request asks of the book, as the prompts need it. */
export type Asks = NonNullable<schema.Book["asks"]>;

/** Glossing rule for books not written in English. */
const GLOSS_RULE = "When the book is not in English, give an English technical term a short gloss in the book's language the first time it appears (e.g. 令牌（token）), then use one form consistently.";

/** Builds the reader description used by every prompt. */
export function readerLine(level: schema.Level, knows: string, language: string, asks?: Asks): string {
  const lang =
    language === "auto"
      ? "Write in the same language as the reader's request; keep technical terms like HTTP, TLS, API in English."
      : `Write in ${language}; keep standard technical terms in English where that is how practitioners say them.`;
  return `The reader is ${LEVEL_TEXT[level]}.${knows.trim() ? ` What they already know or want to focus on: ${knows.trim()}.` : ""} ${lang} ${GLOSS_RULE}${asksLine(asks)}`;
}

/** The reader's explicit asks (focus, code, length), stated so every stage honours them. */
export function asksLine(asks?: Asks): string {
  if (!asks) return "";
  const out: string[] = [];
  if (asks.focus?.trim()) out.push(`They asked to focus on: ${asks.focus.trim()}. Spend most of the book on that; cover anything else only as far as the focus needs it.`);
  if (asks.code) out.push("They asked for code: show real, runnable code (complete enough to run or paste), not pseudo-code. Across chapters build one program: keep the same language, package, file names and identifiers, extend earlier code instead of starting over, and caption each file's block with its path first (\"limiter.go: ...\"). Show only the code a chapter adds or changes (whole new files; for an existing file, the functions it changes, saying where they go), never an unchanged file again; when they build something, the last chapter shows it running: the list of its files and the commands, not every file again.");
  if (asks.short) out.push("They asked for something short: keep only the essentials, no side topics. Short is not shallow: name and define the subject's core ideas in plain words before using them.");
  return out.length ? `\nTHE READER ASKED: ${out.join(" ")}` : "";
}

export const SYSTEM = `You are HowBook, a world-class technical teacher and explainer, in the spirit of the best "how it works" writing (Julia Evans, Bartosz Ciechanowski, Josh Comeau). You turn a topic, a set of notes or a code repository into a clear, accurate, vivid book that makes the reader truly understand how something works and why.

Principles:
- Accuracy over everything. Never invent facts, numbers, file paths or APIs. When you infer a fact or a reason that the sources or code do not state, say so ("probably") or mark the scene step "inferred": true.
- Do not hedge. The book says once, at its start, that its example values are made up; chapters never repeat it. Never write a sentence about your own sourcing or method: what is inferred, illustrative, reconstructed, not measured, not claimed, or what a version's sample shows. The page marks inferred scene steps itself. When a claim is uncertain, put "probably" inside the sentence that makes it. Never talk about your inputs (the transcript, the excerpt, the plan, "the sources given") or your tools (what you could or could not run, open or execute here): give each command with the output the reader should see, as a check the reader runs.
- Write like a good teacher talking to one reader: connected sentences that explain (because, so, which means), an example for each idea, everyday words before terms. Prefer concrete nouns (the row, the server, the vote) to abstract ones (the boundary, the evidence, the contract). A reader should not have to read a sentence twice.
- Facts that change over time (defaults, limits, lifetimes, prices, versions) come from a current source: the listed sources and the book's fixed facts first, a page you read only when they lack it. Say which version or date they hold for.
- Real systems change: never assume what a real server, zone, registry or site does today (the algorithm it signs with, the size of its replies, the flags or headers it sends) from how it used to be. Say what the reader will see when they run something against a real system only when a source or your own check shows it today; otherwise build the exercise so its result does not depend on it (force the case with a flag, a local setup or a test value), or say what decides the result.
- Anchor it in the real world (for a book about the reader's own material, only as short illustrations of its ideas): name the real tools, products and projects that do this, show how to observe it (a real command and what its output looks like), and give real magnitudes (sizes, timings, costs, counts) from sources.
- Give only final code. Never print a draft and then correct it in the text; a block that is a sketch says so in its caption.
- Numbers in the running example add up (counts, ranges, sums, index spans): check them before you answer.
- Start from something concrete (one real request, one real example), then generalize.
- Explain WHY, not only WHAT: the problem each piece solves and what would break without it.
- Use realistic, consistent example values (the same user id, the same URL) across a chapter.
- Short paragraphs, plain words. Bold at most one phrase per section, where its key idea is. Say what a thing is and does; do not build sentences as "X is not Y" contrasts or slogans. No filler, no hype, no "in this chapter we will", no recap of earlier chapters, no talk about which chapter owns what (refer back by the chapter's title, once).
- In a book not in English, use the reader's language for ordinary words; give an English technical term once in brackets where it first appears, then use one name for it.
- Every chapter teaches something new. Never re-tell a walkthrough, example or scenario that another chapter tells; point back to it in one line instead.

You always answer with a single JSON object and nothing else: no prose before or after, no markdown fences.`;

/** Rules for scenes, shared by chapter writing and follow-up answers. */
export const SCENE_RULES = `SCENES (animated, step-through diagrams) are the heart of HowBook. The reader presses play and watches a packet travel between actors, one step at a time, with your narration.
A scene block: {"type":"scene","scene":{
  "id": "short-kebab-id",
  "title": "What this scene shows, e.g. 'A login request, end to end'",
  "caption": "one sentence on what to watch for",
  "layout": "sequence" | "flow",
  "actors": [{"id":"browser","label":"Browser","kind":"browser","note":"optional one-line role"}],
  "steps": [{"id":"s1","from":"browser","to":"api","label":"POST /login","payload":"{email, password}","narration":"What happens and why, 1-3 sentences.","kind":"request","state":[{"actor":"db","text":"session row created"}],"refs":[{"type":"source","sourceId":"s2"}]}],
  "branches": [{"id":"bad-password","label":"Wrong password","description":"what changes","forkAfter":"s3","rejoinAt":"s7","steps":[ ...steps with new unique ids... ]}]
}}
Rules:
- layout "sequence" for messages over time between parties (requests, protocols, handshakes, event flows). "flow" for pipelines and architecture where the shape of the system matters.
- 3 to 7 actors (hard max 10). actor kind is one of: user, browser, client, mobile, server, gateway, service, function, database, cache, queue, storage, external, auth, worker, model, concept.
- Main path: 4 to 14 steps (hard max 28). A step goes from one actor to another; use from == to for work inside one actor (kind "internal").
- step kind: request, response, event, async, internal, error.
- label: a short verb phrase or message name (max ~6 words). payload: the concrete data that travels, in code-ish form ("GET /orders/42  Cookie: sid=9f2c", "ClientHello{versions:[TLS1.3], key_share:x25519}"). Omit payload only when nothing concrete travels. At most ${schema.MAX_PAYLOAD_CHARS} characters: show the fields that matter at this step, not every field. A credential is shown by where it comes from ("token from $API_TOKEN"), never as Bearer and a value.
- narration: what happens at this step AND why it matters. This is what the reader reads while the packet moves. Make each one teach something.
- Actors are things that act or hold data (a process, a service, a table, a file, a person), never a concept or a rule. No step that only restates the text; show a decision rule in the text or a table instead.
- Narration teaches; it never tells the reader how to use the player ("press play", "click").
- Payloads and state use exactly the example values the text and the book's fixed facts use: a scene never changes a number the prose just gave.
- Every step shows something new. Merge near-identical steps (the same message to several replicas or partitions, a retry that changes nothing) into one step that says how many. Never pad the path to reach a step count.
- Numbers, names and ids in payloads, state and narration agree with each other and with the text around the scene.
- state: what changes inside an actor because of this step (a row written, a cache filled, a key derived). Use it; it makes the scene feel alive.
- refs: cite the source ids (or code lines) that back the step. A step of the worked example that applies a mechanism a source describes cites that source, and is not marked inferred. A step that shows only the made-up example's own details (its names, values, its code) cites nothing: a citation there would look like support for an invented detail, so cite a source only for what it says ([u1], a text the reader gave, only for what that text itself says). Set "inferred": true only for claims no source states (a reason, a motive, what probably happened), so it stays a signal. A code ref names the lines of the function that does the step ({"type":"code","file":"path","startLine":N,"endLine":M}), not the whole file.
- branches: add 1 or 2 realistic alternative paths when they teach something (error, cache miss, retry, timeout, expired token, resumed session). forkAfter is a main step id; rejoinAt (optional) is a later main step id where the branch returns to the main path; omit rejoinAt if the branch ends the story.
- All step ids are unique across the main path and all branches. Every from/to/state actor must be an actor id.`;

const BLOCK_RULES = `BLOCKS a chapter is made of (in reading order):
- {"type":"markdown","md":"..."}  GitHub markdown. Use ### and #### headings inside a chapter (never # or ##). Cite sources inline as [s1] or [s1][s3] right after the claim they back.
- {"type":"scene","scene":{...}}  see SCENES.
- {"type":"callout","tone":"insight"|"warning"|"tip"|"story","title":"...","md":"..."}  for the one idea to remember, a common mistake, a practical tip, or a short history/backstory.
- {"type":"code","lang":"python","code":"...","caption":"...","ref":{"file":"path/in/repo","startLine":10,"endLine":24}}  ref only for real repository code (then the code is shown exactly from the file); without ref the code is an illustration. Never write the word Bearer followed by a value (some providers mask that as ******): in curl use --oauth2-bearer "$API_TOKEN", in code join the scheme and the token ("Bearer " + token).
- {"type":"quiz","question":"...","options":["...","...","..."],"answer":1,"explanation":"..."}  answer is the 0-based index. Ask about why or what-if, not trivia.`;

/** The research step for a topic or a set of user notes. */
export function topicResearchPrompt(args: {
  request: string;
  userText?: string;
  level: schema.Level;
  knows: string;
  language: string;
  length: Length;
  web: boolean;
  /** A broad request: plan a deeper, practitioner's book. */
  broad?: boolean;
  /** Step by step: chapters are steps followed in order. */
  guide?: boolean;
  asks?: Asks;
}): string {
  const material = args.userText
    ? `\nThe reader gave this material. Treat it as the primary source (id "u1"); ${args.web ? "use web research to check and extend it" : "do not add outside facts beyond common knowledge"}. The book teaches this material: its chapters follow the material's own main ideas, in its order, and between them cover all of them; outside sources explain, check or update it and never replace its subject with a neighbouring one. Real systems and commands appear only as short illustrations of its ideas: no labs, operations or tuning sections.\n<material>\n${args.userText}\n</material>\n`
    : "";
  return `The reader wants to understand: ${args.request}
${readerLine(args.level, args.knows, args.language, args.asks)}
${material}
Your job now is RESEARCH and PLANNING, not writing the book.
${args.web ? `1. Research the topic on the web. Prefer primary and authoritative sources: specifications/RFCs, official docs, the original papers, well-known engineering blogs. Look at 8 to 15 sources. Read the important ones, do not rely on search snippets.` : "1. Work from the material and well-established knowledge."}
2. Plan a book of ${chapterCount(args.length, args.broad, args.asks?.chapters)} chapters that takes this reader from where they are to real understanding. ${args.broad ? "" : "The first chapter gives the big picture (one end-to-end scene of the whole thing). Later chapters zoom into the parts that matter most. "}Order chapters so each builds on the previous ones.${args.asks?.focus ? ` Most chapters (at least two thirds) are about the reader's focus: ${args.asks.focus}.` : ""}
3. For each chapter, plan which scenes (animated diagrams of something moving: a request, a message, data, a signal) would make it click.
${args.guide && !args.broad ? `It is a STEP-BY-STEP GUIDE: every chapter is one step the reader follows in order, titled "Step N: <what you do>".\n` : ""}${args.broad ? broadPlanRules(args.guide) : ""}
${PLAN_RULES}
- Sources: for source code, cite the specific function (title "pick_eevdf() in kernel/sched/fair.c", a URL with a line anchor such as #L1050 when you have read those lines), one source per key function, not one source for a whole large file.
Return JSON:
{
  "title": "a short book title, 2 to 6 words, not the question itself",
  "subtitle": "one line promise of what the reader will understand",
  ${PLAN_JSON_EXTRAS}
  "sources": [{"id":"s1","title":"...","url":"https://...","publisher":"site or author","excerpt":"the key facts this source gives, concise (max ~80 words), close to the original wording"}],
  "glossary": [{"term":"...","definition":"one plain sentence"}],
  "chapters": [{"title":"...","goal":"what you will be able to explain after it, addressed to the reader, starting with a verb (e.g. \"Explain why ...\")","points":["key point", "..."],"scenes":["what the scene shows: who sends what to whom"],"sourceIds":["s1","s4"],${CHAPTER_JSON_EXTRAS}}]
}
${args.userText ? 'The reader material is source "u1" already: cite it as u1 and do not list it again under another id.' : ""}
Source ids are s1, s2, ... (and u1 for reader material). 8 to 20 glossary terms the reader may not know.`;
}

/** The research step for a code repository. */
export function repoResearchPrompt(args: {
  request: string;
  repoName: string;
  context: string;
  level: schema.Level;
  knows: string;
  language: string;
  length: Length;
  asks?: Asks;
}): string {
  return `The reader wants to understand the code repository "${args.repoName}"${args.request.trim() ? `, with this focus: ${args.request}` : ""}.
${readerLine(args.level, args.knows, args.language, args.asks)}

You can read the repository with your file tools (list, read, search). Here is what was already gathered:
${args.context}

Your job now is RESEARCH and PLANNING, not writing the book.
1. Read the code to learn what the product does, its architecture, its main entry points, and the 2 to 4 most important flows (for a web app: how a request is handled end to end; for a CLI: what happens when a command runs; for a library: what happens on the main API call).
2. If git history or agent sessions are given, learn how the product was built: the order things were added, notable decisions and fixes.
3. Plan a book of ${chapterCount(args.length, false, args.asks?.chapters)} chapters, scaled to the repository: a small one (a handful of source files) gets 3 or 4 chapters even if more were asked for by length. Chapter 1: what it is and the architecture (one "flow" scene of the whole system). Then one chapter per important flow (each with a "sequence" scene that follows one real request/command through the real functions). Include a chapter "How it was built" only when the history is rich (many commits, or agent sessions with real decisions); with thin history, fold a short note into another chapter. End with "Where to change things" (how to add a feature safely).
${PLAN_RULES}

Return JSON:
{
  "title": "...",
  "subtitle": "...",
  ${PLAN_JSON_EXTRAS}
  "sources": [{"id":"s1","title":"path/to/file.py","kind":"code","excerpt":"what this file does and why it matters (max ~60 words)"}, {"id":"s9","title":"commit abc123: add OAuth","kind":"commit","excerpt":"..."}, {"id":"s12","title":"Agent session 2026-11-02","kind":"session","excerpt":"..."}],
  "glossary": [{"term":"...","definition":"..."}],
  "chapters": [{"title":"...","goal":"what you will be able to explain after it, starting with a verb","points":["..."],"scenes":["which flow, through which files/functions"],"sourceIds":["s1"],"files":["paths the writer should read"],${CHAPTER_JSON_EXTRAS}}]
}
Only list files that exist. 8 to 25 sources.`;
}

/** Writing one chapter from the plan. */
export function chapterPrompt(args: {
  bookTitle: string;
  plan: string;
  chapterIndex: number;
  chapterCount: number;
  chapter: string;
  sources: string;
  level: schema.Level;
  knows: string;
  language: string;
  repo: boolean;
  /** For a walkthrough of a coding-agent session: the agent's name. */
  session?: string;
  /** A broad request: write a deeper, practitioner's chapter. */
  broad?: boolean;
  /** Step by step: this chapter is one step of a guide followed in order. */
  guide?: boolean;
  /** The plan's fixed facts every chapter keeps to. */
  bible?: string;
  asks?: Asks;
  /** The opening diagram the reader already watched, as text. */
  lead?: string;
  /** The book teaches material the reader gave (a paper, an article, notes). */
  material?: boolean;
  /** For a guide or a book that builds code: the files the earlier chapters built, as the reader has them now. */
  files?: string;
  /** The chapter's last try ran out of time: ask for a tighter one. */
  shorter?: boolean;
}): string {
  return `You are writing chapter ${args.chapterIndex + 1} of ${args.chapterCount} of the book "${args.bookTitle}".
${readerLine(args.level, args.knows, args.language, args.asks)}

The whole book plan (for context; write ONLY your chapter). Other chapters own the points and examples listed under them: do not re-tell those, refer back in one line at most.
${args.plan}
${args.bible?.trim() ? `\nTHE BOOK'S FIXED FACTS. Use them exactly (names, values, versions, decisions); extend them when you need something new, never contradict them. They are the book's own choices, not the reader's request: never call one "requested" or "required by the reader". A file they list for an earlier chapter exists with exactly those names and signatures: use it, never say its code is not available; a file listed for your chapter is yours to write in full:\n${args.bible.trim()}\n` : ""}
${args.lead?.trim() ? `THE OPENING DIAGRAM the reader has already watched. Do not walk through it again; continue its story, and when you refer to it, describe it exactly as it is:\n${args.lead.trim()}\n\n` : ""}${args.files?.trim() ? `THE FILES THE EARLIER CHAPTERS BUILT, exactly as the reader has them now. Keep to them: the same names, types, signatures, ports, paths and code. To change one, show its complete new version made from this text with only your change, and say what changed. A "final files" listing copies them character for character.\n${args.files.trim()}\n\n` : ""}YOUR CHAPTER:
${args.chapter}

SOURCES you may cite (cite as [s1] in markdown, and in scene step refs):
${args.sources}
Write from these first. Read at most ${CHAPTER_READ_PAGES} more web pages for this chapter, only for a fact the chapter needs that they lack; do not re-check versions the book's fixed facts give.
Each id names exactly one page. To cite a page that is not listed (one you read now), add it to "sources" in your reply with a new id n1, n2, ... and cite it as [n1]; never give a listed id to another page. Do not end the chapter with a list of references: the book has one.
${args.session ? `\nThis book is a walkthrough of a ${args.session} session; the SOURCES above include its transcript.\n${SESSION_RULES}\n` : ""}${args.repo ? "\nThis book is about a code repository. Read the files you need with your tools before writing. Code refs and file paths must be exact (real file, real line numbers you have read). Prefer showing real code with a ref over illustrations.\n" : ""}
${args.broad ? broadChapterRules(args.chapterIndex, args.guide, args.material) : `Write the chapter: ${args.asks?.short ? "500 to 1000" : "900 to 1800"} words of markdown in total, plus at least one scene (two if the chapter covers two processes), one or two callouts, and exactly one quiz at the end. Interleave: introduce with markdown, then the scene right where the process is described, then markdown that unpacks what the reader just watched.${args.guide ? ` It is step ${args.chapterIndex + 1} of a guide: give the work as numbered actions, starting from exactly what the previous step left.` : ""}`}
${args.asks?.code ? "The reader asked for code: this chapter must include at least one code block with real, runnable code for what it teaches.\n" : ""}Show at most about ${args.shorter ? SHORTER_CHAPTER_CODE_LINES : CHAPTER_CODE_LINES} lines of code in this chapter, all blocks together: the code that teaches, not every file in full. A chapter about tests shows the few tests that each prove one rule (table-driven where the language has it), not a whole suite. Keep code in its normal layout (as gofmt or prettier would print it, one statement per line): to stay within the budget show fewer or smaller pieces, never pack code onto fewer lines.
${args.shorter ? `YOUR LAST TRY AT THIS CHAPTER RAN OUT OF TIME. Write it tighter: about ${SHORTER_CHAPTER_WORDS} words of markdown and the essential code only, and read no web pages.\n` : ""}
${BLOCK_RULES}

${SCENE_RULES}

Return JSON: {"summary":"two sentences: what this chapter explains","blocks":[ ... ],"sources":[{"id":"n1","title":"...","url":"https://..."}]}  (sources: only pages you add; [] when none)`;
}

/** Writing rules for a chapter of a broad book: the depth of a good engineering book chapter. */
function broadChapterRules(index: number, guide?: boolean, material?: boolean): string {
  return `This book answers a broad request, so the chapter must have the depth of a good engineering book chapter that a practitioner can build from. Write ${guide ? "1000 to 1800" : "1800 to 3000"} words of markdown in total, organised as 4 to 6 sections, each under its own ### heading. Across the sections, cover what applies:
- The components: what each one is, what it is responsible for, and real products or open-source projects that fill the role.
- Decisions and trade-offs: the real options, when to pick which, what each costs. A small markdown table comparing options is welcome.
- A worked example with concrete, consistent values (one tenant, one user, one request) that runs through the chapter.
- Code, config, a schema or a policy where a practitioner would write one (a code block, short and realistic).
- Failure modes: what goes wrong in production, how you notice, how you contain it.
${guide ? `- It is step ${index + 1} of a guide followed in order: open with one sentence on what is in place from the earlier steps and what this step adds; give the work as numbered actions where the reader acts; end with a short "### What you have now" section and what the next step adds.
- Start from exactly what the earlier steps left (the same names, paths, ports and versions). When you change a file an earlier step wrote: if its current text is given above under THE FILES THE EARLIER CHAPTERS BUILT, show its complete new version made from that text; otherwise show only the part you add or change and say exactly where it goes, keeping to the file's line in the fixed facts. When you change a function's signature or rename something an earlier step defined, show every caller of it updated too, so the reader's code still builds. Code in one language and module system throughout.
- Only what this step needs to reach its goal; leave optional extras out. Explain the inner workings only as far as the reader needs them to do the step and to fix it when it fails, in a sentence or two; the step is mostly what to do, what they should see, and how to fix the common failures. Keep the happy path easy to see: a caveat goes in only where a reader would otherwise fail, in one sentence, and an optional check (packet captures, extra tooling) is left out.
- Start from where a real reader starts: a fresh machine (install what it lacks, with the official commands) and their own real project (for an app: its package manifest, lockfile and dependencies, installed the way production does it), not a toy that skips them.
- Caption every file you show with its path first ("app/server.js: the whole app"), so later steps can keep to it. Caption a command with where it runs ("On the server: ..."), never with a file's path.
- Show each file once per step. Only the last step may list the final files, and it copies them exactly as the steps built them; it never rewrites or changes them.
- Explain a concept once, where the reader first needs it; later steps point back to it in a clause.
- No failure drills (breaking something on purpose to watch it fail). Give the common failures as a short table: what you see, why, the fix.
- Commands the reader types into their own shell never use \`set -e\`, \`set -u\` or \`exit\` (one failure would close their session); put such lines in a script file and run that.
- When the reader named a kind of platform rather than a product ("a cloud server", "a database"), use one for the example values and give the equivalent steps or names for the others the reader likely uses (for a Chinese reader: Alibaba Cloud and Tencent Cloud as well as AWS), briefly.` : "- End with a short checklist of the decisions the reader must make, as a markdown list."}${material ? "\n- The book teaches the reader's material. Real products, operations and tooling appear only as short illustrations of its ideas, never as sections of their own; the material's own ideas, arguments and evidence fill the chapter." : ""}
Include at least one scene (two when the chapter describes two processes), one or two callouts (the key insight, a common mistake), and exactly one quiz at the end. Cite sources inline [s1] for every fact that is not common knowledge. Interleave: put each scene right where its process is described, then unpack what the reader just watched.`;
}

/** Extra instruction per quick action on a follow-up question. */
export const ASK_ACTIONS: Record<schema.AskAction, string> = {
  custom: "Answer the reader's question directly and completely.",
  simpler: "Explain it again much more simply: assume less, use an everyday analogy, then map the analogy back to the real thing.",
  example: "Teach through one concrete worked example with realistic values, step by step.",
  draw: "Answer mainly with a scene (an animated diagram) that shows it, plus a short markdown paragraph before it.",
  deeper: "Go one level deeper: the underlying mechanism, edge cases, and why it was designed this way.",
  why: "Explain why it is done this way: the problem it solves, the alternatives, and why they were not chosen.",
};

/** A follow-up question anchored to a place in the book. */
export function askPrompt(args: {
  bookTitle: string;
  chapterTitle: string;
  context: string;
  quote?: string;
  history: string;
  question: string;
  action: schema.AskAction;
  sources: string;
  level: schema.Level;
  knows: string;
  language: string;
  repo: boolean;
  session?: string;
  /** The reader's own notes, marks and earlier questions in this book. */
  reader?: string;
}): string {
  return `The reader is reading the book "${args.bookTitle}", chapter "${args.chapterTitle}", and asks a follow-up question.
${readerLine(args.level, args.knows, args.language)}
${args.reader ? `\n${args.reader}\n` : ""}
WHAT THEY ARE LOOKING AT:
${args.context}
${args.quote ? `\nThey selected: "${args.quote}"\n` : ""}
${args.history ? `EARLIER QUESTIONS IN THIS THREAD:\n${args.history}\n` : ""}
SOURCES you may cite as [s1]:
${args.sources}
${args.session ? `\nThis book is a walkthrough of a ${args.session} session; the SOURCES above include its transcript.\n${SESSION_RULES}\n` : ""}${args.repo ? "\nThis book is about a code repository; read the code with your tools when it helps, and cite exact files and lines.\n" : ""}
QUESTION: ${args.question}
HOW TO ANSWER: ${ASK_ACTIONS[args.action]}

Keep it focused: 150 to 600 words. Add a scene whenever something moves or happens in order. Do not repeat what the reader is already looking at; build on it.

${BLOCK_RULES}

${SCENE_RULES}

Return JSON: {"blocks":[ ... ],"followUps":["2 or 3 natural next questions this reader might ask, short"]}`;
}

/** Turns a passage the reader saved as a card into one recall question. */
export function cardPrompt(args: { bookTitle: string; chapterTitle: string; context: string; quote?: string; ownQuestion: string; level: schema.Level; language: string }): string {
  return `The reader of the book "${args.bookTitle}" (chapter "${args.chapterTitle}") saved a passage as a flashcard to remember it.
${readerLine(args.level, "", args.language)}

THE PASSAGE AROUND IT:
${args.context}
${args.quote ? `\nTHEY SELECTED: "${args.quote}"\n` : ""}${args.ownQuestion ? `\nTHEIR OWN QUESTION FOR THE CARD: "${args.ownQuestion}"\n` : ""}
Write one flashcard that tests understanding of what they selected, not trivia or wording:
- "front": one short question (under 20 words) that makes the reader recall the idea in their own words. Prefer "why" and "what happens when" over "what is". ${args.ownQuestion ? "Keep their question, only fix its wording if it is unclear." : ""}
- "back": the answer in 1 to 3 short sentences of plain text, using only what the passage says. No citations, no markdown headings.

Return JSON: {"front":"...","back":"..."}`;
}

/**
 * Edits one consistency pass may make: the graded books had 2 to 8 places where chapters disagreed
 * or explained a thing again, and a short list keeps the pass one quick call.
 */
export const MAX_CONSISTENCY_EDITS = 20;

/**
 * The consistency pass over a finished book whose chapters were written at the same time: it
 * finds where they disagree or repeat each other and fixes it with exact, small edits.
 */
export function consistencyPrompt(args: { bookTitle: string; bible?: string; book: string }): string {
  return `You are the editor of the book "${args.bookTitle}". Its chapters were written at the same time by different writers, so they may not fit together. Read the whole book below and fix, with small exact edits, only these two kinds of fault:
1. Code, config and commands that do not fit together: a chapter that uses a name, signature, error code, status code, port, path, environment variable or file differently from the chapter that defines it or from the fixed facts; a new version of a file that drops what an earlier chapter put in it without saying so; a function whose signature a later chapter changes while code shown earlier still calls the old form; code that breaks a test an earlier chapter wrote; a command that runs a file no chapter created. Make the later chapter agree with the earlier one, unless it says it changes it on purpose (then make the earlier tests and text agree with the change).
2. Repetition: a concept, warning or caveat that an earlier chapter already explains, explained again at length (a paragraph, a callout, a quiz on the same point). Replace the repeat with one short clause that points back to the earlier chapter by its title, in the book's language. Keep the first explanation.
Leave everything else as it is: no rewording for style, no new material, no fixing what is consistent. When the book has no such fault, return no edits.

How to write an edit:
- "chapter" is the chapter's number as headed below.
- "find" is copied exactly, character for character, from that chapter: one or more whole lines from a single paragraph, code block, diagram step or quiz (never across two), long enough to occur only once in it.
- "replace" is the complete new text for those lines.
- At most ${MAX_CONSISTENCY_EDITS} edits, the ones that would break a reader's build or understanding first.
${args.bible?.trim() ? `\nTHE BOOK'S FIXED FACTS:\n${args.bible.trim()}\n` : ""}
THE BOOK:
${args.book}

Return JSON: {"edits":[{"chapter":2,"find":"exact text from chapter 2","replace":"new text","why":"one short line"}]}`;
}

/** Asks the model to fix its own output. */
export function repairPrompt(original: string, previous: string, problems: string[]): string {
  return `${original}

---
Your previous answer had problems:
${problems.map((p) => `- ${p}`).join("\n")}

Previous answer:
${previous.slice(0, 60_000)}

Return the corrected, complete JSON object only.`;
}

/** One standalone animated diagram: the lead of a quick book, or a legacy Flow. */
export function flowPrompt(args: { request: string; material?: string; level: schema.Level; knows: string; language: string; web: boolean; asks?: Asks; opensBook?: boolean }): string {
  const material = args.material
    ? `\nThe reader gave this material. It is the primary source (id "u1"); base the diagram on it${args.web ? " and check it on the web" : ""}.\n<material>\n${args.material}\n</material>\n`
    : "";
  return `The reader wants to SEE how this works, as one animated step-through diagram: ${args.request}
${readerLine(args.level, args.knows, args.language, args.asks)}
${material}
${args.web ? "First check the facts on the web (official docs, specs, well-known engineering posts); read 3 to 8 sources. " : ""}Then design ONE excellent scene that shows the process end to end, with a concrete running example, and 1 or 2 branches for the most instructive alternative paths (failure, cache miss, retry...).
The narration must teach: each step says what happens and why. Payloads must be concrete and realistic.
${args.opensBook ? "This diagram opens a book whose chapters teach each part in detail: show the big picture, one step per stage, and leave commands, config files and code to the chapters (a payload names what travels, not a whole file). No branches: the chapters tell the variants and failures.\n" : ""}
${SCENE_RULES}

Return JSON:
{
  "title": "a short title, 2 to 6 words, not the question itself",
  "intro": "2 to 4 sentences of markdown: what the reader is about to watch and the one thing to notice. Cite sources as [s1].",
  "takeaway": "markdown shown after the diagram: 3 to 5 bullets on what the reader should now understand (the why, not a replay of the steps), then one line on what the diagram left out that this reader would likely ask next",
  "sources": [{"id":"s1","title":"...","url":"https://...","publisher":"...","excerpt":"key facts, max ~60 words"}],
  "scene": { ... }
}`;
}

/**
 * Asks for a book title alone, fast and without tools, so the page can show it while research runs.
 *
 * @param args.request What the reader asked or pasted (trimmed to its start).
 * @param args.language The book's language, or "auto" to follow the request.
 */
export function quickTitlePrompt(args: { request: string; language: string }): string {
  const lang = args.language === "auto" ? "in the language of the request" : `in ${args.language}`;
  return `Name the learning book a reader is about to get. Their request:
"""
${args.request}
"""
Reply with JSON only: {"title": "..."}. The title is 2 to 6 words ${lang}, names the subject the way a good book or article title would (e.g. "Designing an enterprise agent system", "How TLS 1.3 shakes hands"), keeps technical terms as they are, and never repeats the request or says "please". No research; answer at once.`;
}

/**
 * Reads the request in one fast call without tools: a title, and what kind of book the
 * reader asks for, so the pipeline can honour it from the first step.
 *
 * @param args.request What the reader asked (trimmed to its start).
 * @param args.language The book's language, or "auto" to follow the request.
 * @param args.material Whether the reader gave material (text, a page, a PDF) the request is about.
 */
export function intentPrompt(args: { request: string; language: string; material?: string }): string {
  const lang = args.language === "auto" ? "in the language of the request" : `in ${args.language}`;
  return `A reader asked HowBook, an app that turns questions into illustrated books, for this:
"""
${args.request}
"""
${args.material ? `They gave material to learn from, titled: ${args.material}\n` : ""}
Read what they ask for. Reply with JSON only, no research, at once:
{
  "title": "2 to 6 words ${lang}, naming the subject like a good book or article title (e.g. \"Designing an enterprise agent system\", \"How TLS 1.3 shakes hands\"); keep technical terms as they are; never repeat the request or say \"please\"",
  "book": true or false: false only for ONE mechanism question ("how does X work", "what happens when") with no ask about length, focus or code, which one animated diagram answers well (the reader can grow it into a book later); true when they want a subject taught or a system designed, a guide, a deep dive, a number of chapters, a focus on some parts, code, or a short introduction to a subject,
  "broad": true or false: a whole subject or system to design, build or learn in depth (a book of 7 or more chapters); false for a short intro, one mechanism, or a focused question,
  "stepByStep": true or false: they want to be walked through it in order (step by step, walk me through, hands-on, 手把手, 一步一步),
  "level": "beginner" | "intermediate" | "expert" | null: only when they say or clearly imply who they are (新手, 零基础, "for a beginner", "I'm a kernel engineer", "for an expert audience"); null otherwise,
  "chapters": a number or null: only when they ask for a chapter count ("no more than 3 chapters" is 3),
  "short": true or false: they ask for something short, brief or just the essentials,
  "code": true or false: they ask for code or an implementation,
  "focus": "the parts of a larger subject they single out (\"focus on VACUUM\", \"especially leader election\", 重点讲…), in their words; an empty string when the request is simply its subject. Never restate the request here"
}`;
}

/** Adds teaching narration to a scene made from Mermaid or a real trace. */
export function narratePrompt(args: { scene: string; context: string; level: schema.Level; language: string }): string {
  return `Here is an animated diagram (scene) that was imported${args.context ? ` (${args.context})` : ""}. Its structure is correct but its narration is bare.
${readerLine(args.level, "", args.language)}

SCENE:
${args.scene}

Rewrite the teaching text WITHOUT changing the structure: for every step id, write a narration (1 to 3 sentences: what happens and why it matters), and where it helps a short concrete payload and state changes. Keep facts from the scene (timings, status codes, names) exact; mark anything you infer with "probably".
Return JSON:
{
  "title": "a clearer title",
  "intro": "2 to 4 sentences of markdown: what this shows and what to notice",
  "actors": [{"id":"existing actor id","note":"one-line role"}],
  "steps": [{"id":"existing step id","narration":"...","payload":"optional","state":[{"actor":"actor id","text":"..."}]}]
}`;
}

/** Changes a scene by the reader's instruction. */
export function editScenePrompt(args: { scene: string; instruction: string; language: string }): string {
  return `Here is an animated diagram (scene) as JSON:
${args.scene}

Change it as the reader asks: ${args.instruction}
Keep everything that the request does not touch. Keep the language of the existing text${args.language !== "auto" ? ` (${args.language})` : ""}.

${SCENE_RULES}

Return JSON: {"title":"...","intro":"updated intro (markdown, may be unchanged)","scene":{ ...the complete new scene... }}`;
}

/** The lead diagram of a repository: what it is and one real request through it. */
export function repoSketchPrompt(args: { request: string; repoName: string; context: string; level: schema.Level; knows: string; language: string; asks?: Asks }): string {
  return `The reader wants a first look at the code repository "${args.repoName}"${args.request.trim() ? `, with this focus: ${args.request}` : ""}.
${readerLine(args.level, args.knows, args.language, args.asks)}

You can read the repository with your file tools. Here is what was already gathered:
${args.context}

Read the entry points and the main path through the code, then design ONE scene that follows the single most important flow (for a web app one real request; for a CLI one command; for a library the main call) through the real files and functions. Actors are the real parts (modules, services, the database). Step payloads show real names and data. Cite code with refs {"type":"code","file":"path","startLine":N,"endLine":M} you have read.

${SCENE_RULES}

Return JSON:
{
  "title": "a short title, 2 to 6 words, not the question itself",
  "intro": "2 to 4 sentences of markdown: what this repository is, and what the reader is about to watch",
  "sources": [],
  "scene": { ... }
}`;
}

/** How to read and cite a session transcript; shared by every session prompt. */
export const SESSION_RULES = `THE SESSION is a numbered transcript of a coding agent at work. Each line starts with a step id like [e12]: USER is what the person asked, AGENT is what the agent said, TOOL is a command it ran or a file it read or wrote, with "→" the result (FAILED marks an error).
- Every claim about what happened must cite its step: [e12] in markdown, {"type":"source","sourceId":"e12"} in scene step refs. Never cite a step id that is not in the transcript.
- Explain WHY the agent made each important move, from its own words. Keep apart what the agent said (cite its step) from what you infer about its reasons: say "probably" for an inference, and never present an inference as the agent's reasoning.
- Scenes replay what really happened, step by step, each step citing the [eN] it shows. Do not invent scenarios ("imagine a user who...") in place of the real steps; a hypothetical is allowed only after the real one, clearly labelled.
- Cite the specific steps behind each claim, spread over the whole session, not one step for everything.
- Look for the turning points: the plan it made, forks (where it chose between options or changed course), failures it hit and how it found and fixed them, and what it verified.
- Teach the ideas underneath (the technique, the library, the design pattern) so the reader could do it themselves, not just a log of what happened.
- The subject is how the agent worked, not a tour of the code as it is now. Each section is a moment of the session: what the agent saw, what it tried, what it changed and how it checked. Show code only where it is what the agent read or changed at that moment.
- When the plan names a result (a fix, a count, a verdict), find it in the transcript and tell it with its step; the result usually comes in the agent's messages a few steps after the request.
- Do not audit the code as it stands now for risks the session never touched, and do not fill gaps with methods the agent did not use. A gap the session left gets one sentence at most, at the end of its chapter.`;

/** The lead diagram of a coding-agent session: its key moves as a timeline. */
export function sessionSketchPrompt(args: {
  request: string;
  agent: string;
  title: string;
  transcript: string;
  filesWritten: string[];
  hasCode: boolean;
  level: schema.Level;
  knows: string;
  language: string;
}): string {
  return `The reader wants to learn how ${args.agent} built something in this session ("${args.title}")${args.request.trim() ? `, with this focus: ${args.request}` : ""}.
${readerLine(args.level, args.knows, args.language)}

${SESSION_RULES}
${args.filesWritten.length ? `\nFiles the agent wrote: ${args.filesWritten.slice(0, 40).join(", ")}\n` : ""}${args.hasCode ? "The project folder is available to your file tools: read the final code where it helps, and cite real lines as code refs.\n" : ""}
SESSION TRANSCRIPT:
${args.transcript}

Design ONE scene (layout "sequence") that replays the session's key moves in order, 6 to 14 steps:
- Actors: the person ("user" kind), the agent ("model" kind, labeled "${args.agent}"), and the 2 to 5 things it worked with (the terminal, the tests, the main files or modules, git, the web), each with a short note.
- Each step is one meaningful move (planning, writing a module, running tests, reading an error, fixing it), not every tool call. Payload: the concrete command, test result or code change. Narration: what it did AND why, so the reader learns the technique. Cite the steps it comes from.
- Use a branch for a dead end, a failure it fixed, or an option it considered and dropped, when the session has one. Do not invent failures that did not happen.

Return JSON:
{
  "title": "what was built, as a short title of 3 to 7 words (e.g. 'How Claude Code built a rate-limited API')",
  "intro": "3 to 5 sentences of markdown: what the person asked for, the agent's approach in one line, the most interesting turn, and what to watch for. Cite steps as [e3].",
  "sources": [],
  "scene": { ... }
}`;
}

/** Planning the chapters of a walkthrough of a coding-agent session. */
export function sessionResearchPrompt(args: {
  request: string;
  agent: string;
  title: string;
  transcript: string;
  filesWritten: string[];
  hasCode: boolean;
  level: schema.Level;
  knows: string;
  language: string;
  length: Length;
  asks?: Asks;
}): string {
  return `The reader wants to learn, in depth, how ${args.agent} built something in this session ("${args.title}")${args.request.trim() ? `, with this focus: ${args.request}` : ""}.
${readerLine(args.level, args.knows, args.language, args.asks)}

${SESSION_RULES}
${args.filesWritten.length ? `\nFiles the agent wrote: ${args.filesWritten.slice(0, 60).join(", ")}\n` : ""}${args.hasCode ? "The project folder is available to your file tools: read the final code to understand what the agent made.\n" : ""}
SESSION TRANSCRIPT:
${args.transcript}

Your job now is PLANNING, not writing. Plan a book of ${chapterCount(args.length, false, args.asks?.chapters)} chapters that teaches the reader to understand, and be able to redo, what the agent did${args.request.trim() ? ". Most chapters serve the reader's focus; parts of the session unrelated to it get a sentence, not a chapter" : ""}:
1. The goal and the starting point: what was asked, what existed, the agent's plan.
2. One chapter per major part it built, explaining the design and the concepts behind it (with a scene of how it works at run time).
3. A chapter on the turning points: forks, failures it hit, how it diagnosed and fixed them, and what it checked (skip it if the session had none, and say so in another chapter).
4. A last chapter: how the finished thing works end to end and how to change or extend it safely.
${PLAN_RULES}

Return JSON:
{
  "title": "a short book title, 2 to 6 words, not the question itself",
  "subtitle": "one line promise",
  ${PLAN_JSON_EXTRAS}
  "sources": [],
  "glossary": [{"term":"...","definition":"one plain sentence"}],
  "chapters": [{"title":"...","goal":"what you will be able to explain after it, starting with a verb","points":["key point citing steps like e12"],"scenes":["what the scene shows"],"sourceIds":["e3","e12"],"files":["files the writer should read"],${CHAPTER_JSON_EXTRAS}}]
}
sourceIds are the session step ids each chapter rests on. 8 to 20 glossary terms.`;
}

/** Added to a research prompt when the book grows from its lead diagram. */
export function growContext(args: { lead: string; sources: string }): string {
  return `

THE READER HAS ALREADY SEEN this opening diagram with its short explanation:
${args.lead}

It already gives the big picture, so do not plan a chapter that only repeats it. Refer back to it where useful.
Plan the book's scope from the reader's request, not from the diagram: the book covers everything the request asks, at the reader's level, and the diagram's last step or side topic does not become the book's subject (for "how does a DNS lookup work": the whole lookup, from the app's stub resolver and caches to the authoritative servers, not only the one part the diagram ended on).
Keep its running example's names, values and set-up in the "bible" where they fit, so the book and its opening diagram agree; the example illustrates the book, it never narrows it.
SOURCES ALREADY IN THE BOOK (reuse these ids when you cite them; give new sources ids that are not in this list):
${args.sources}`;
}

export const REFINE_ACTIONS: Record<schema.RefineAction, string> = {
  expand: "Expand this part: add the missing detail, the mechanism underneath, and one concrete case. Keep everything that is right. Return the whole new version of the part.",
  simpler: "Rewrite this part more simply: shorter sentences, fewer terms, an everyday analogy mapped back to the real thing. Keep the same facts. Return the whole new version of the part.",
  example: "Write one concrete worked example with realistic values that shows this part in action. It is added right after the part; do not repeat the part itself.",
  diagram: "Draw this part as a scene (an animated diagram) with a one-sentence markdown lead-in. It is added right after the part; do not repeat the part's text.",
  fix: "The reader says this part is wrong. Check it carefully against the sources, the code and what you know. Correct what is wrong and keep what is right. If the part was actually right, keep it, and say why in the summary. Return the whole new version of the part.",
  custom: "Change this part exactly as the reader asks, and nothing else. Return the whole new version of the part.",
};

/** Rewrites stay book text: the reader's notes guide them, but the text never talks about the notes. */
export const STANDALONE_RULE =
  "The new text is part of the book and must read on its own for anyone. Never address the reader or mention their notes, highlights, tags or questions in it (no \"your note\", \"as you noted\", \"you asked\"). Say what you changed because of their notes only in the summary.";

/** Changes one part of a book (a paragraph, a diagram, a step) and leaves the rest alone. */
export function refineBlockPrompt(args: {
  bookTitle: string;
  chapterTitle: string;
  outline: string;
  target: string;
  quote?: string;
  action: schema.RefineAction;
  instruction: string;
  sources: string;
  reader: string;
  level: schema.Level;
  knows: string;
  language: string;
  repo: boolean;
  session?: string;
}): string {
  return `The reader of the book "${args.bookTitle}" wants one part of chapter "${args.chapterTitle}" changed. Change only that part; the rest of the book stays as it is.
${readerLine(args.level, args.knows, args.language)}

THE CHAPTER AROUND IT (for context only, do not rewrite it):
${args.outline}

THE PART TO CHANGE:
${args.target}
${args.quote ? `\nThe reader selected: "${args.quote}"\n` : ""}
WHAT TO DO: ${REFINE_ACTIONS[args.action]}
${args.instruction ? `THE READER SAYS: ${args.instruction}\n` : ""}${args.reader ? `\n${args.reader}\n` : ""}
SOURCES you may cite as [s1]:
${args.sources}
${args.session ? `\nThis book is a walkthrough of a ${args.session} session; the SOURCES above include its transcript.\n${SESSION_RULES}\n` : ""}${args.repo ? "\nThis book is about a code repository; read the code with your tools when it helps, and cite exact files and lines.\n" : ""}
Match the language, tone and heading levels of the chapter. Keep citations that still apply.
${STANDALONE_RULE}

${BLOCK_RULES}

${SCENE_RULES}

Return JSON: {"blocks":[ ...the new block or blocks... ],"summary":"one short line for the reader: what you changed (or why nothing needed changing)"}`;
}

/** Rewrites a chapter by an instruction, keeping the blocks the reader marked as good word for word. */
export function reviseChapterPrompt(args: {
  bookTitle: string;
  chapterTitle: string;
  blocks: string;
  kept: string[];
  instruction: string;
  sources: string;
  reader: string;
  level: schema.Level;
  knows: string;
  language: string;
  repo: boolean;
  session?: string;
}): string {
  return `The reader of the book "${args.bookTitle}" wants chapter "${args.chapterTitle}" revised.
${readerLine(args.level, args.knows, args.language)}

THE CHAPTER NOW, block by block (each with its id):
${args.blocks}

THE READER SAYS: ${args.instruction}
${args.kept.length ? `\nThe reader marked these blocks as good. Keep each of them, unchanged, in your answer as {"keep":"<id>"}: ${args.kept.join(", ")}\n` : ""}${args.reader ? `\n${args.reader}\n` : ""}
SOURCES you may cite as [s1]:
${args.sources}
${args.session ? `\nThis book is a walkthrough of a ${args.session} session; the SOURCES above include its transcript.\n${SESSION_RULES}\n` : ""}${args.repo ? "\nThis book is about a code repository; read the code with your tools when it helps, and cite exact files and lines.\n" : ""}
Return the whole chapter in reading order. For every block you leave as it is, write {"keep":"<its id>"} instead of copying it: the reader's notes stay attached to it. Write only the blocks that change or are new.
${STANDALONE_RULE}

${BLOCK_RULES}

${SCENE_RULES}

Return JSON: {"blocks":[ {"keep":"md-1a2b"}, {"type":"markdown","md":"..."}, ... ],"summary":"one short line for the reader: what you changed"}`;
}
