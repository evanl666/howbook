/**
 * Coding-agent sessions recorded on this computer (Claude Code, Codex, GitHub
 * Copilot CLI): finding them, and reading one into numbered steps a model can
 * cite as [e12] and a reader can open.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as look from "../shared/look";
import * as schema from "../shared/schema";

export type Agent = schema.AgentKind;
export const AGENTS: Agent[] = [...schema.AgentKind.options];
export const AGENT_LABEL = look.AGENT_LABEL;

/** Newest session files read per agent when listing; older ones are rarely what people want to study. */
export const FILES_SCANNED = 80;
/** A session with fewer steps than this is a probe or a one-liner, not a build worth studying. */
export const MIN_STEPS = 12;
/** Bytes read to find a log's folder when filtering by folder; the folder is in the first event or two. */
export const CWD_BYTES = 64 * 1024;
/** Bytes read from the start of a log when listing: enough for the title, folder and first steps; big logs would take seconds. */
export const HEAD_BYTES = 256 * 1024;
/** Characters kept of a session title made from its first prompt. */
export const TITLE_CHARS = 90;
/** Characters of a step kept in the parsed session (the reader's view and the model's longest excerpt). */
export const STEP_TEXT_CHARS = 4000;
/** Characters of a tool result kept per step. */
export const RESULT_CHARS = 2000;
/** Transcript budget for a model call: about 25k tokens, leaving room for the instructions and the answer. */
export const TRANSCRIPT_CHARS = 100_000;
/** Copilot session names HowBook and scripted batches give their own runs; those are not sessions to study. */
const OWN_RUN = /^(HowBook model call|batch:)/;

export interface SessionInfo {
  agent: Agent;
  id: string;
  file: string;
  cwd: string;
  title: string;
  startedAt: string;
  updatedAt: string;
  prompts: number;
  /** Steps counted; a lower bound when `more` is set. */
  steps: number;
  /** True when the listing read only the start of a long log. */
  more?: boolean;
  bytes: number;
}

export type StepKind = "user" | "agent" | "tool";

export interface SessionStep {
  /** 1-based; cited as [e<n>]. */
  n: number;
  kind: StepKind;
  at?: string;
  /** The prompt, the agent's words, or for a tool the command or file it touched. */
  text: string;
  tool?: string;
  result?: string;
  failed?: boolean;
  /** Files this step wrote (edits, new files, patches). */
  writes?: string[];
}

export interface ParsedSession extends SessionInfo {
  stepsList: SessionStep[];
  /** Every file the agent wrote, in first-write order. */
  filesWritten: string[];
}

type Json = Record<string, unknown>;

function readJsonl(file: string, maxBytes?: number): Json[] {
  let text: string;
  try {
    if (maxBytes === undefined) text = fs.readFileSync(file, "utf8");
    else {
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(maxBytes);
        const n = fs.readSync(fd, buf, 0, maxBytes, 0);
        text = buf.subarray(0, n).toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return [];
  }
  const out: Json[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Json);
    } catch {
      // A running session can end in a partial line.
    }
  }
  return out;
}

/** A readable title from a first prompt: the title of a task envelope, else its first plain line. */
export function titleFrom(prompt: string): string {
  const envelope = /^\s*<message\b[^>]*\btitle="([^"]+)"/.exec(prompt);
  if (envelope) return envelope[1]!.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const plain = prompt.replace(/<[^>]+>/g, " ").split("\n").map((l) => l.trim()).find(Boolean);
  return plain ?? "";
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Wrapper text agents inject as "user" turns: environment blocks, command echoes, caveats. */
export function isNoise(text: string): boolean {
  return /^\s*<(environment_context|user_instructions|command-|local-command|system-reminder|system|permissions)/.test(text) || text.startsWith("Caveat:") || !text.trim();
}

function textParts(content: unknown, types: string[]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c): c is Json => !!c && typeof c === "object" && types.includes(String((c as Json).type)))
    .map((c) => String(c.text ?? ""))
    .join("\n");
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === "string" ? c : str((c as Json)?.text) ?? "")).join("\n");
  if (content && typeof content === "object") return str((content as Json).content) ?? str((content as Json).text) ?? JSON.stringify(content);
  return "";
}

/** Files named in an apply_patch body. */
export function patchFiles(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) out.push(m[1]!.trim());
  return out;
}

/** Files a shell command writes with a heredoc (`cat > src/a.js <<'EOF'`), the way agents often create files. Temp files are left out. */
export function heredocFiles(cmd: string): string[] {
  const out: string[] = [];
  for (const m of cmd.matchAll(/\bcat\s+>>?\s*(["']?)([^\s"'<>|;&]+)\1\s*<</g)) {
    const file = m[2]!;
    if (file.startsWith("/tmp/") || file.startsWith("$") || out.includes(file)) continue;
    out.push(file);
  }
  return out;
}

/**
 * A one-line description of a tool call and the files it writes.
 *
 * @param name - The tool's name as the agent logged it.
 * @param input - Its arguments: an object, a JSON string, or raw text (Codex custom tools).
 */
export function describeTool(name: string, input: unknown): { text: string; writes: string[] } {
  let args: unknown = input;
  if (typeof input === "string") {
    try {
      args = JSON.parse(input);
    } catch {
      args = input;
    }
  }
  if (typeof args === "string") {
    const files = patchFiles(args);
    return { text: files.length ? `patch ${files.join(", ")}` : args, writes: files };
  }
  const a = (args ?? {}) as Json;
  const file = str(a.file_path) ?? str(a.path) ?? str(a.filePath) ?? str(a.notebook_path);
  const writes = /^(edit|write|create|multiedit|str_replace|notebookedit|apply_patch)/i.test(name) && file ? [file] : [];
  const cmd = Array.isArray(a.command) ? (a.command as unknown[]).map(String).join(" ") : str(a.command) ?? str(a.cmd);
  if (cmd) {
    const files = patchFiles(cmd);
    return { text: cmd, writes: files.length ? files : heredocFiles(cmd) };
  }
  if (file) return { text: [file, str(a.pattern) ?? str(a.old_str)?.split("\n")[0] ?? ""].filter(Boolean).join("  "), writes };
  const lead = str(a.pattern) ?? str(a.query) ?? str(a.url) ?? str(a.description) ?? str(a.prompt) ?? str(a.input);
  return { text: lead ?? clip(JSON.stringify(a), 300), writes };
}

/** Builds steps one by one and pairs tool results with their calls. */
class Steps {
  list: SessionStep[] = [];
  private open = new Map<string, SessionStep>();

  add(kind: StepKind, text: string, extra: Partial<SessionStep> = {}, callId?: string): void {
    const trimmed = text.trim();
    if (!trimmed && kind !== "tool") return;
    const last = this.list[this.list.length - 1];
    // Agents often stream one reply as several messages; one step reads better.
    if (kind === "agent" && last?.kind === "agent") {
      last.text = clip(`${last.text}\n\n${trimmed}`, STEP_TEXT_CHARS);
      return;
    }
    const step: SessionStep = { n: this.list.length + 1, kind, text: clip(trimmed, STEP_TEXT_CHARS), ...extra };
    this.list.push(step);
    if (callId) this.open.set(callId, step);
  }

  result(callId: string | undefined, text: string, failed: boolean): void {
    const step = callId ? this.open.get(callId) : undefined;
    if (!step) return;
    step.result = clip(text.trim(), RESULT_CHARS);
    if (failed) step.failed = true;
    this.open.delete(callId!);
  }
}

/** Heuristic for a failed command when the log has no explicit error flag. */
function looksFailed(text: string): boolean {
  return /(exit code|exited with|Exit code:?)\s*[1-9]|^error[:\s]|Traceback \(most recent|\bFAIL\b|command not found/im.test(text.slice(0, 2000));
}

/** Tools that only record intent or plans; they add nothing to a walkthrough. */
const QUIET_TOOLS = new Set(["report_intent", "TodoWrite", "update_plan", "think", "sql", "store_memory"]);

function parseClaude(events: Json[]): { steps: Steps; cwd: string; title?: string } {
  const steps = new Steps();
  let cwd = "";
  let title: string | undefined;
  for (const ev of events) {
    if (ev.type === "summary" && typeof ev.summary === "string") title ??= ev.summary;
    if (ev.isSidechain || ev.isMeta) continue;
    if (!cwd && typeof ev.cwd === "string") cwd = ev.cwd;
    const at = str(ev.timestamp);
    const content = (ev.message as Json | undefined)?.content;
    if (ev.type === "user") {
      if (Array.isArray(content)) {
        for (const c of content as Json[]) {
          if (c?.type === "tool_result") steps.result(str(c.tool_use_id), resultText(c.content), c.is_error === true);
        }
      }
      const text = textParts(content, ["text"]);
      if (text && !isNoise(text)) steps.add("user", text, { at });
    } else if (ev.type === "assistant" && Array.isArray(content)) {
      for (const c of content as Json[]) {
        if (c?.type === "text") steps.add("agent", String(c.text ?? ""), { at });
        else if (c?.type === "tool_use" && !QUIET_TOOLS.has(String(c.name))) {
          const d = describeTool(String(c.name), c.input);
          steps.add("tool", d.text, { at, tool: String(c.name), writes: d.writes.length ? d.writes : undefined }, str(c.id));
        }
      }
    }
  }
  return { steps, cwd, title };
}

function parseCodex(events: Json[]): { steps: Steps; cwd: string; title?: string } {
  const steps = new Steps();
  let cwd = "";
  for (const ev of events) {
    const p = (ev.payload ?? {}) as Json;
    const at = str(ev.timestamp);
    if (ev.type === "session_meta") cwd ||= str(p.cwd) ?? "";
    if (ev.type !== "response_item") continue;
    if (p.type === "message") {
      if (p.role === "user") {
        const text = textParts(p.content, ["input_text"]);
        if (!isNoise(text) && !/^\s*<message from="system"/.test(text)) steps.add("user", text, { at });
      } else if (p.role === "assistant") steps.add("agent", textParts(p.content, ["output_text"]), { at });
    } else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      const name = str(p.name) ?? "shell";
      if (QUIET_TOOLS.has(name)) continue;
      const d = describeTool(name, p.arguments ?? p.input ?? p.action);
      steps.add("tool", d.text, { at, tool: name, writes: d.writes.length ? d.writes : undefined }, str(p.call_id));
    } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output" || p.type === "local_shell_call_output") {
      let out = p.output;
      if (typeof out === "string") {
        try {
          const j = JSON.parse(out) as Json;
          out = str(j.output) ?? out;
        } catch {
          // Plain text output.
        }
      }
      const text = resultText(out);
      steps.result(str(p.call_id), text, looksFailed(text));
    }
  }
  return { steps, cwd };
}

function parseCopilot(events: Json[]): { steps: Steps; cwd: string; title?: string } {
  const steps = new Steps();
  let cwd = "";
  for (const ev of events) {
    const d = (ev.data ?? {}) as Json;
    const at = str(ev.timestamp);
    if (ev.type === "session.start") cwd ||= str((d.context as Json | undefined)?.cwd) ?? "";
    else if (ev.type === "user.message") {
      const text = str(d.content) ?? "";
      if (!isNoise(text)) steps.add("user", text, { at });
    } else if (ev.type === "assistant.message") steps.add("agent", str(d.content) ?? "", { at });
    else if (ev.type === "tool.execution_start") {
      const name = str(d.toolName) ?? "tool";
      if (QUIET_TOOLS.has(name)) continue;
      const t = describeTool(name, d.arguments);
      steps.add("tool", t.text, { at, tool: name, writes: t.writes.length ? t.writes : undefined }, str(d.toolCallId));
    } else if (ev.type === "tool.execution_complete") {
      const r = (d.result ?? {}) as Json;
      const text = str(r.content) ?? str((d.error as Json | undefined)?.message) ?? "";
      steps.result(str(d.toolCallId), text, d.success === false);
    }
  }
  return { steps, cwd };
}

/** A tiny YAML reader for Copilot's flat workspace.yaml (key: value lines only). */
function flatYaml(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = /^([a-z_]+):\s*(.*)$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
    }
  } catch {
    // No metadata; the events still tell the story.
  }
  return out;
}

export interface Homes {
  claude: string;
  codex: string;
  copilot: string;
}

/** Where each agent keeps its sessions; the env vars let tests and unusual setups point elsewhere. */
export function defaultHomes(): Homes {
  const home = os.homedir();
  return {
    claude: process.env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"),
    codex: process.env.CODEX_HOME ?? path.join(home, ".codex"),
    copilot: process.env.COPILOT_HOME ?? path.join(home, ".copilot"),
  };
}

function newestFiles(dir: string, depth: number, match: (name: string) => boolean): { file: string; mtime: number }[] {
  const out: { file: string; mtime: number }[] = [];
  const walk = (d: string, level: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory() && level < depth) walk(full, level + 1);
      else if (e.isFile() && match(e.name)) {
        try {
          out.push({ file: full, mtime: fs.statSync(full).mtimeMs });
        } catch {
          // Removed while listing.
        }
      }
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

function candidates(agent: Agent, homes: Homes): { file: string; mtime: number }[] {
  if (agent === "claude") {
    // ~/.claude/projects/<folder>/<uuid>.jsonl; deeper files are subagent transcripts.
    const root = path.join(homes.claude, "projects");
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root).filter((d) => !CLAUDE_TEMP_DIR.test(d));
    } catch {
      return [];
    }
    return dirs.flatMap((d) => newestFiles(path.join(root, d), 0, (n) => n.endsWith(".jsonl"))).sort((a, b) => b.mtime - a.mtime);
  }
  if (agent === "codex") return newestFiles(path.join(homes.codex, "sessions"), 4, (n) => n.endsWith(".jsonl"));
  return newestFiles(path.join(homes.copilot, "session-state"), 1, (n) => n === "events.jsonl");
}

/** The agent that wrote a session file, judged by where it lives. */
export function agentOf(file: string, homes: Homes = defaultHomes()): Agent | undefined {
  const f = path.resolve(file);
  if (f.startsWith(path.resolve(homes.claude) + path.sep)) return "claude";
  if (f.startsWith(path.resolve(homes.codex) + path.sep)) return "codex";
  if (f.startsWith(path.resolve(homes.copilot) + path.sep)) return "copilot";
  return undefined;
}

/** Env vars an agent sets for the commands it runs, naming its own session. */
export const SESSION_ID_ENV: Record<Agent, string[]> = {
  claude: ["CLAUDE_CODE_SESSION_ID"],
  codex: ["CODEX_THREAD_ID", "CODEX_SESSION_ID"],
  copilot: ["COPILOT_AGENT_SESSION_ID"],
};

/**
 * The log of the agent session this process runs in, when it runs inside
 * Claude Code, Codex or Copilot CLI and that agent names its session in the
 * environment. Agents nest (one can start another), so several may be named:
 * the one written to most recently is the one at work now.
 *
 * @param env - The environment to read (default process.env).
 * @param homes - Where the agents keep their logs.
 * @returns The log file, or undefined when no named session is found.
 */
export function currentSession(env: NodeJS.ProcessEnv = process.env, homes: Homes = defaultHomes()): string | undefined {
  let best: { file: string; mtime: number } | undefined;
  for (const agent of AGENTS) {
    const ids = SESSION_ID_ENV[agent].map((k) => env[k]?.trim()).filter((v): v is string => !!v && /^[\w-]{8,}$/.test(v));
    if (!ids.length) continue;
    for (const c of candidates(agent, homes)) {
      const name = agent === "copilot" ? path.basename(path.dirname(c.file)) : path.basename(c.file, ".jsonl");
      if (ids.some((id) => name === id || name.endsWith(`-${id}`)) && (!best || c.mtime > best.mtime)) best = c;
    }
  }
  return best?.file;
}

/** Shows paths inside the session's folder relative to it: shorter, and they match code refs. */
function relativize(list: SessionStep[], cwd: string): void {
  const root = cwd.endsWith("/") ? cwd : `${cwd}/`;
  const strip = (t: string): string => t.split(root).join("");
  // `cd "<the session folder>" && …` says nothing the reader needs; keep the command after it.
  const quoted = cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cdIntoCwd = new RegExp(`^cd\\s+(["']?)${quoted}/?\\1\\s*(?:&&|;)\\s*`);
  for (const s of list) {
    if (s.kind !== "tool") continue;
    s.text = strip(s.text.replace(cdIntoCwd, ""));
    if (s.result) s.result = strip(s.result);
    if (s.writes) s.writes = s.writes.map((w) => (w.startsWith(root) ? w.slice(root.length) : w));
  }
}

/**
 * Reads one session file into numbered steps.
 *
 * @param agent - Which agent wrote it (the formats differ).
 * @param file - Path to the .jsonl log (Copilot: the session's events.jsonl).
 * @returns The parsed session; an unreadable or empty file gives zero steps, not an error.
 */
export function parseSession(agent: Agent, file: string, maxBytes?: number): ParsedSession {
  const events = readJsonl(file, maxBytes);
  const parsed = agent === "claude" ? parseClaude(events) : agent === "codex" ? parseCodex(events) : parseCopilot(events);
  const meta = agent === "copilot" ? flatYaml(path.join(path.dirname(file), "workspace.yaml")) : {};
  const list = parsed.steps.list;
  const cwd = meta.cwd || parsed.cwd;
  if (cwd) relativize(list, cwd);
  const firstPrompt = list.find((s) => s.kind === "user")?.text ?? "";
  const times = list.map((s) => s.at).filter((t): t is string => !!t);
  let mtime = "";
  let bytes = 0;
  try {
    const st = fs.statSync(file);
    mtime = st.mtime.toISOString();
    bytes = st.size;
  } catch {
    // Missing file: no steps either.
  }
  const filesWritten: string[] = [];
  for (const s of list) for (const w of s.writes ?? []) if (!filesWritten.includes(w)) filesWritten.push(w);
  const id = agent === "copilot" ? path.basename(path.dirname(file)) : path.basename(file, ".jsonl").replace(/^rollout-[\dT-]+-/, "");
  const title = meta.name && !OWN_RUN.test(meta.name) ? meta.name : meta.summary || parsed.title || titleFrom(firstPrompt) || "Untitled session";
  return {
    agent,
    id,
    file,
    cwd,
    title: clip(title.trim(), TITLE_CHARS),
    startedAt: meta.created_at || times[0] || mtime,
    // A partly read log's last step is not its end; the file's mtime is.
    updatedAt: maxBytes !== undefined && bytes > maxBytes ? mtime : meta.updated_at || times[times.length - 1] || mtime,
    more: maxBytes !== undefined && bytes > maxBytes ? true : undefined,
    bytes,
    prompts: list.filter((s) => s.kind === "user").length,
    steps: list.length,
    stepsList: list,
    filesWritten,
  };
}

const TEMP_ROOTS = [os.tmpdir(), "/tmp", "/private/tmp", "/private/var/folders", "/var/folders"];

/** Model calls and probes (HowBook's own and other tools') run in a scratch folder. */
function inTemp(cwd: string): boolean {
  return TEMP_ROOTS.some((t) => cwd === t || cwd.startsWith(t.endsWith("/") ? t : t + "/"));
}

/** Claude names project folders after their path; temp-folder ones are skipped before reading. */
const CLAUDE_TEMP_DIR = /^-(private-)?(tmp|var-folders)(-|$)/;

function isOwnRun(agent: Agent, file: string, info: SessionInfo): boolean {
  if (agent === "copilot") {
    const name = flatYaml(path.join(path.dirname(file), "workspace.yaml")).name ?? "";
    if (OWN_RUN.test(name)) return true;
  }
  return !info.cwd || inTemp(info.cwd);
}

const listCache = new Map<string, { key: string; info: SessionInfo }>();

/** A session's listing entry from the head of its log, cached until the file changes. */
function headInfo(agent: Agent, file: string, mtime: number): SessionInfo {
  const key = String(mtime);
  const hit = listCache.get(file);
  if (hit?.key === key) return hit.info;
  const { stepsList: _steps, filesWritten: _files, ...info } = parseSession(agent, file, HEAD_BYTES);
  listCache.set(file, { key, info });
  return info;
}

/** The folder a log was recorded in, read from its first events only. */
function quickCwd(agent: Agent, file: string): string {
  if (agent === "copilot") {
    const yamlCwd = flatYaml(path.join(path.dirname(file), "workspace.yaml")).cwd;
    if (yamlCwd) return yamlCwd;
  }
  for (const ev of readJsonl(file, CWD_BYTES)) {
    const cwd = str(ev.cwd) ?? str((ev.payload as Json | undefined)?.cwd) ?? str(((ev.data as Json | undefined)?.context as Json | undefined)?.cwd);
    if (cwd) return cwd;
  }
  return "";
}

const within = (dir: string, root: string): boolean => {
  const d = path.resolve(dir);
  return d === root || d.startsWith(root + path.sep);
};

/**
 * Recent sessions worth studying, newest first, across all three agents.
 *
 * @param options.limit - How many to return.
 * @param options.cwd - Only sessions run in this folder (or below it).
 * @param options.scanned - Newest log files checked per agent (default FILES_SCANNED).
 * @param options.minSteps - Fewer steps than this is a probe, left out (default MIN_STEPS).
 * @param options.homes - Where the agents keep their logs.
 */
export function listSessions(options: ListOptions = {}): SessionInfo[] {
  return finish([...sessionInfos(options)], options);
}

/**
 * `listSessions` without holding the server: it yields to other requests between log files, so a
 * slow disk (hundreds of logs, a busy machine) never freezes the app.
 */
export async function listSessionsAsync(options: ListOptions = {}): Promise<SessionInfo[]> {
  const out: SessionInfo[] = [];
  for (const info of sessionInfos(options, true)) {
    if (info) out.push(info);
    await new Promise((r) => setImmediate(r));
  }
  return finish(out, options);
}

export interface ListOptions {
  limit?: number;
  cwd?: string;
  scanned?: number;
  minSteps?: number;
  homes?: Homes;
}

/** Each matching session; with `ticks`, also undefined after each file checked, as a point to yield. */
function sessionInfos(options: ListOptions, ticks: true): Generator<SessionInfo | undefined>;
function sessionInfos(options: ListOptions): Generator<SessionInfo>;
function* sessionInfos(options: ListOptions, ticks = false): Generator<SessionInfo | undefined> {
  const homes = options.homes ?? defaultHomes();
  const want = options.cwd ? path.resolve(options.cwd) : undefined;
  const minSteps = options.minSteps ?? MIN_STEPS;
  for (const agent of AGENTS) {
    for (const { file, mtime } of candidates(agent, homes).slice(0, options.scanned ?? FILES_SCANNED)) {
      if (ticks) yield undefined;
      if (want && !within(quickCwd(agent, file) || "/", want)) continue;
      const info = headInfo(agent, file, mtime);
      if (info.steps < minSteps || !info.prompts || isOwnRun(agent, file, info)) continue;
      yield info;
    }
  }
}

function finish(out: SessionInfo[], options: ListOptions): SessionInfo[] {
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return options.limit ? out.slice(0, options.limit) : out;
}

/** The step as one transcript line at a given detail level. */
function line(s: SessionStep, textCap: number, resultCap: number): string {
  const head = `[e${s.n}]`;
  if (s.kind === "user") return `${head} USER: ${clip(s.text, textCap * 2)}`;
  if (s.kind === "agent") return `${head} AGENT: ${clip(s.text, textCap)}`;
  const res = s.result && resultCap > 0 ? `\n    → ${s.failed ? "FAILED: " : ""}${clip(s.result.replace(/\s+\n/g, "\n"), s.failed ? resultCap * 2 : resultCap)}` : s.failed ? "\n    → FAILED" : "";
  const writes = s.writes?.length ? ` (writes ${s.writes.join(", ")})` : "";
  return `${head} TOOL ${s.tool}: ${clip(s.text, textCap)}${writes}${res}`;
}

/** Steps shown before a step the caller asked about: the request that led to it. */
const FOCUS_BEFORE = 2;
/** A step asked about is followed until the agent has spoken this many times: its result and its report. */
const FOCUS_AGENT_REPLIES = 2;
/** Nor further than this many steps, so one focus cannot take the whole budget. */
const FOCUS_SPAN = 40;
/** The detail level (index into DETAIL) for a step the caller cited. */
const FOCUS_DETAIL = 1;
/** And for the steps around it: enough to see what a command returned. */
const NEAR_DETAIL = 2;
/** Messages about the topic may fill the transcript up to this share, so the rest of the session still shows. */
const RELEVANT_SHARE = 0.6;

/** A turn's report (the agent's last message before the person writes again), clipped to its results. */
const TURN_REPORT_CHARS = 800;

/**
 * The agent's report on each request: its last message before the next USER step, and its last
 * message of all. In a long session this is where the results of a turn are, often many steps
 * after the request.
 *
 * @returns Step indexes, ascending; empty when the agent never spoke.
 */
export function turnReports(steps: SessionStep[]): number[] {
  const out: number[] = [];
  let last = -1;
  steps.forEach((s, i) => {
    if (s.kind === "user" && last >= 0) {
      out.push(last);
      last = -1;
    } else if (s.kind === "agent") last = i;
  });
  if (last >= 0) out.push(last);
  return out;
}

/** A topic term that many of the agent's messages use is not distinctive; above this share it is ignored. */
const TERM_MAX_SHARE = 0.03;
/** But a term in this many messages or fewer always counts, however short the session. */
const TERM_MIN_COUNT = 3;

/**
 * The agent's messages about a topic, most relevant first: those that use the topic's
 * distinctive names and identifiers (people, functions, commit hashes), the words few of the
 * agent's other messages use.
 *
 * @param topic Free text, e.g. a chapter plan; its words of 4+ letters, identifiers and hashes are the terms.
 * @returns Step indexes; empty for an empty topic or a session with no agent messages.
 */
export function relevantSteps(steps: SessionStep[], topic: string): number[] {
  const agent = steps.flatMap((s, i) => (s.kind === "agent" ? [{ i, text: s.text.toLowerCase() }] : []));
  if (!topic.trim() || !agent.length) return [];
  const words = new Set((topic.match(/[A-Za-z][\w-]{3,}|\b[0-9a-f]{7,40}\b/g) ?? []).map((w) => w.toLowerCase()));
  const limit = Math.max(TERM_MIN_COUNT, Math.floor(agent.length * TERM_MAX_SHARE));
  const terms = [...words].filter((w) => {
    const n = agent.filter((a) => a.text.includes(w)).length;
    return n > 0 && n <= limit;
  });
  if (!terms.length) return [];
  return agent
    .map((a) => ({ i: a.i, hits: terms.filter((t) => a.text.includes(t)).length }))
    .filter((a) => a.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.i - a.i)
    .map((a) => a.i);
}

/**
 * The step indexes around the steps a caller asked about (by step number): a little before each,
 * after it until the agent has reported back, and the agent's report at the end of that turn.
 */
export function focusWindows(steps: SessionStep[], focus: number[]): Set<number> {
  const at = new Map(steps.map((s, i) => [s.n, i]));
  const reports = turnReports(steps);
  const out = new Set<number>();
  for (const n of focus) {
    const start = at.get(n);
    if (start === undefined) continue;
    let replies = 0;
    for (let i = Math.max(0, start - FOCUS_BEFORE); i < steps.length && i <= start + FOCUS_SPAN && replies < FOCUS_AGENT_REPLIES; i++) {
      out.add(i);
      if (i > start && steps[i]!.kind === "agent") replies++;
    }
    const report = reports.find((r) => r >= start);
    if (report !== undefined) out.add(report);
  }
  return out;
}

/** Detail levels tried from richest to leanest until the transcript fits. */
const DETAIL = [
  [1500, 600],
  [800, 300],
  [400, 160],
  [240, 0],
  [120, 0],
] as const;

/** The agent's last message is usually its summary of what it did: kept longer than other steps. */
export const LAST_AGENT_CHARS = 2000;

/**
 * Indexes 0..n-1 in an order that covers the range evenly at every prefix: the ends, the
 * middle, then the quarters, the eighths and so on. Taking a prefix keeps an even sample.
 *
 * @param n How many items; 0 gives an empty list.
 */
export function spreadOrder(n: number): number[] {
  if (n <= 0) return [];
  const order: number[] = [0];
  const seen = new Set(order);
  if (n > 1) {
    order.push(n - 1);
    seen.add(n - 1);
  }
  let spans: [number, number][] = [[0, n - 1]];
  while (spans.length) {
    const next: [number, number][] = [];
    for (const [a, b] of spans) {
      if (b - a < 2) continue;
      const mid = Math.floor((a + b) / 2);
      if (!seen.has(mid)) {
        seen.add(mid);
        order.push(mid);
      }
      next.push([a, mid], [mid, b]);
    }
    spans = next;
  }
  return order;
}

/**
 * The session as an indexed transcript that fits a budget: long sessions lose
 * detail first, then quiet steps spread evenly over the session (prompts, failures,
 * the agent's messages and its last word are kept).
 *
 * @param steps - Parsed steps; may be empty.
 * @param budget - Maximum characters.
 */
export function renderTranscript(steps: SessionStep[], budget = TRANSCRIPT_CHARS, focus: number[] = [], topic = ""): string {
  if (!steps.length) return "(The session has no steps.)";
  const lastAgent = steps.map((s) => s.kind).lastIndexOf("agent");
  for (const [textCap, resultCap] of DETAIL) {
    const text = steps.map((s, i) => line(s, i === lastAgent ? Math.max(textCap, LAST_AGENT_CHARS) : textCap, resultCap)).join("\n");
    if (text.length <= budget) return text;
  }
  // Still too long: keep prompts, the steps the caller asked about with what followed them, the
  // agent's last word, its report on each request, failures and what it said, then spread the rest evenly over the session, so
  // the middle of a long session is not lost.
  const [textCap] = DETAIL[DETAIL.length - 1]!;
  const [focusText, focusResult] = DETAIL[FOCUS_DETAIL]!;
  const [nearText, nearResult] = DETAIL[NEAR_DETAIL]!;
  const cited = new Set(focus);
  const near = focusWindows(steps, focus);
  const reports = turnReports(steps);
  const relevant = relevantSteps(steps, topic);
  const isReport = new Set([...reports, ...relevant]);
  const lines = steps.map((s, i) => ({
    s,
    text:
      i === lastAgent ? line(s, LAST_AGENT_CHARS, 0)
      : cited.has(s.n) ? line(s, s.kind === "agent" ? LAST_AGENT_CHARS : focusText, focusResult)
      : isReport.has(i) || (near.has(i) && s.kind === "agent") ? line(s, TURN_REPORT_CHARS, 0)
      : near.has(i) ? line(s, nearText, nearResult)
      : line(s, textCap, s.failed ? 160 : 0),
  }));
  const keep = new Set<number>();
  let used = 0;
  const take = (i: number): void => {
    if (keep.has(i) || used + lines[i]!.text.length > budget) return;
    keep.add(i);
    used += lines[i]!.text.length + 1;
  };
  lines.forEach((l, i) => l.s.kind === "user" && take(i));
  lines.forEach((l, i) => cited.has(l.s.n) && take(i));
  if (lastAgent >= 0) take(lastAgent);
  for (const i of relevant) if (used < budget * RELEVANT_SHARE) take(i);
  for (const i of [...near].sort((a, b) => a - b)) take(i);
  for (const i of reports) take(i);
  lines.forEach((l, i) => l.s.failed && take(i));
  lines.forEach((l, i) => l.s.kind === "agent" && take(i));
  for (const i of spreadOrder(lines.length)) take(i);
  const out: string[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep.has(i)) {
      if (skipped) out.push(`… ${skipped} step(s) left out …`);
      skipped = 0;
      out.push(l.text);
    } else skipped++;
  });
  if (skipped) out.push(`… ${skipped} step(s) left out …`);
  return out.join("\n");
}

/** A short title for a step, used on its citation pill. */
export function stepTitle(s: SessionStep): string {
  if (s.kind === "user") return `Step ${s.n} · you asked`;
  if (s.kind === "agent") return `Step ${s.n} · agent said`;
  const verb = s.writes?.length ? `edited ${path.basename(s.writes[0]!)}` : `${s.tool}: ${clip(s.text.split("\n")[0] ?? "", 40)}`;
  return `Step ${s.n} · ${s.failed ? "failed · " : ""}${verb}`;
}
