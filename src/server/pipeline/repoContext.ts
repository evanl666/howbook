/**
 * What HowBook gathers about a repository before the model reads it: the file
 * tree, README, manifests, git history, and coding-agent sessions run in it.
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as repoTools from "../repoTools";

/** Paths shown in the tree; the model can list more with its tools. */
export const TREE_PATHS = 400;
/** README lines included up front: enough for the pitch and the quick start. */
export const README_LINES = 160;
/** Commits included: enough to see the arc of a small project. */
export const GIT_COMMITS = 80;
/** Agent sessions summarized; older ones add little. */
export const MAX_SESSIONS = 25;
/** Codex keeps every session in one tree; only the newest files are checked for this repo. */
export const CODEX_FILES_SCANNED = 600;
/** Characters kept of a session's first prompt. */
export const PROMPT_CHARS = 300;

const MANIFESTS = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "requirements.txt", "Gemfile", "pom.xml", "build.gradle", "composer.json", "Package.swift"];

export interface AgentSession {
  agent: "claude" | "codex";
  startedAt: string;
  firstPrompt: string;
  prompts: number;
}

export interface RepoContext {
  name: string;
  head?: string;
  files: string[];
  readme?: string;
  manifests: { file: string; text: string }[];
  commits: string[];
  sessions: AgentSession[];
}

function git(root: string, args: string[]): string | undefined {
  try {
    return childProcess.execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 }).trim();
  } catch {
    return undefined;
  }
}

/**
 * Gathers the repository context.
 *
 * @param root - An existing directory (a git repository or a plain folder).
 * @throws Error when root is not a directory.
 */
export function scan(root: string): RepoContext {
  if (!fs.statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
  const files = repoTools.listFiles(root);
  const readmeFile = files.find((f) => /^readme(\.[a-z]+)?$/i.test(f));
  const readme = readmeFile ? repoTools.readLines(root, readmeFile, 1, README_LINES) : undefined;
  const manifests = MANIFESTS.filter((m) => files.includes(m)).map((file) => ({
    file,
    text: repoTools.readLines(root, file, 1, 80),
  }));
  const log = git(root, ["log", `-n${GIT_COMMITS}`, "--date=short", "--pretty=format:%h %ad %s"]);
  return {
    name: path.basename(path.resolve(root)),
    head: git(root, ["rev-parse", "--short", "HEAD"]),
    files,
    readme,
    manifests,
    commits: log ? log.split("\n") : [],
    sessions: [...claudeSessions(root), ...codexSessions(root)]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, MAX_SESSIONS),
  };
}

/** Text of a user message in a Claude or Codex log line, when it is a real prompt (not a tool result). */
function promptText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = content
      .filter((c) => c && typeof c === "object" && ((c as { type?: string }).type === "text" || (c as { type?: string }).type === "input_text"))
      .map((c) => String((c as { text?: string }).text ?? ""));
    return texts.length ? texts.join("\n") : undefined;
  }
  return undefined;
}

function isNoise(text: string): boolean {
  return /^\s*<(environment_context|user_instructions|command-|local-command|system)/.test(text) || text.startsWith("Caveat:");
}

function readJsonl(file: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // Logs can end in a partial line while a session is running.
    }
  }
  return out;
}

/** Claude Code sessions run in this folder: ~/.claude/projects/<path with / and . as ->/*.jsonl. */
export function claudeSessions(root: string, claudeHome = path.join(os.homedir(), ".claude")): AgentSession[] {
  const dir = path.join(claudeHome, "projects", path.resolve(root).replace(/[^a-zA-Z0-9]/g, "-"));
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const out: AgentSession[] = [];
  for (const f of files) {
    const prompts: string[] = [];
    let startedAt = "";
    for (const ev of readJsonl(path.join(dir, f))) {
      if (!startedAt && typeof ev.timestamp === "string") startedAt = ev.timestamp;
      if (ev.type !== "user" || ev.isMeta) continue;
      const text = promptText((ev.message as { content?: unknown } | undefined)?.content);
      if (text && !isNoise(text)) prompts.push(text);
    }
    if (prompts.length) out.push({ agent: "claude", startedAt, firstPrompt: prompts[0]!.slice(0, PROMPT_CHARS), prompts: prompts.length });
  }
  return out;
}

/** Codex sessions whose recorded cwd is this folder (newest CODEX_FILES_SCANNED files checked). */
export function codexSessions(root: string, codexHome = path.join(os.homedir(), ".codex")): AgentSession[] {
  const want = path.resolve(root);
  const files: { file: string; mtime: number }[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (e.isFile() && e.name.endsWith(".jsonl")) files.push({ file: full, mtime: fs.statSync(full).mtimeMs });
    }
  };
  walk(path.join(codexHome, "sessions"), 0);
  files.sort((a, b) => b.mtime - a.mtime);
  const out: AgentSession[] = [];
  for (const { file } of files.slice(0, CODEX_FILES_SCANNED)) {
    const events = readJsonl(file);
    const meta = events.find((e) => e.type === "session_meta")?.payload as { cwd?: string; timestamp?: string } | undefined;
    if (!meta?.cwd || path.resolve(meta.cwd) !== want) continue;
    const prompts: string[] = [];
    for (const ev of events) {
      const p = ev.payload as { type?: string; role?: string; content?: unknown } | undefined;
      if (ev.type === "response_item" && p?.type === "message" && p.role === "user") {
        const text = promptText(p.content);
        if (text && !isNoise(text)) prompts.push(text);
      }
    }
    if (prompts.length) {
      out.push({ agent: "codex", startedAt: meta.timestamp ?? String(events[0]?.timestamp ?? ""), firstPrompt: prompts[0]!.slice(0, PROMPT_CHARS), prompts: prompts.length });
    }
  }
  return out;
}

/** The context as prompt text. */
export function render(ctx: RepoContext): string {
  const parts: string[] = [];
  const shown = ctx.files.slice(0, TREE_PATHS);
  parts.push(`FILES (${ctx.files.length}${ctx.files.length > shown.length ? `, first ${shown.length} shown` : ""}):\n${shown.join("\n")}`);
  if (ctx.readme) parts.push(`README:\n${ctx.readme}`);
  for (const m of ctx.manifests) parts.push(`${m.file}:\n${m.text}`);
  if (ctx.commits.length) parts.push(`GIT HISTORY (newest first, ${ctx.commits.length} commits):\n${ctx.commits.join("\n")}`);
  if (ctx.sessions.length) {
    parts.push(
      `CODING-AGENT SESSIONS IN THIS REPO (newest first; how the AI was asked to build it):\n${ctx.sessions
        .map((s) => `- ${s.startedAt.slice(0, 10)} ${s.agent}, ${s.prompts} prompt(s), first: ${s.firstPrompt.replace(/\s+/g, " ")}`)
        .join("\n")}`,
    );
  }
  return parts.join("\n\n");
}
