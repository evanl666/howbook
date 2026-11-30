/**
 * Runs a signed-in local CLI (Claude Code, Codex or GitHub Copilot CLI) as the model, so people who
 * already use one need no API key.
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import * as types from "./types";

/** `--version` should answer at once; past this the CLI is treated as missing. */
const VERSION_CHECK_TIMEOUT_MS = 15_000;
/** Longest activity line, so one long query does not flood the progress feed. */
const MAX_ACTIVITY_CHARS = 90;
/** A failure reason is longer than an activity line: it must keep "try again at …" and similar advice. */
const MAX_FAILURE_CHARS = 240;

/** Longest URL kept in a "Reading <url>" line: whole, so the page can show its site and title, but bounded. */
const MAX_URL_CHARS = 500;

/** A "Reading <url>" line with the URL kept whole (up to MAX_URL_CHARS). */
function readingUrl(url: string): string {
  return `Reading ${url.replace(/\s+/g, "").slice(0, MAX_URL_CHARS)}`;
}

function shorten(text: string, max = MAX_ACTIVITY_CHARS): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/** A child environment without markers that make a nested CLI think it runs inside itself. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

function checkVersion(bin: string): Promise<types.Availability> {
  return new Promise((resolve) => {
    childProcess.execFile(bin, ["--version"], { timeout: VERSION_CHECK_TIMEOUT_MS, env: childEnv() }, (err) => {
      if (err) resolve({ ok: false, reason: `${bin} is not installed or not on PATH` });
      else resolve({ ok: true });
    });
  });
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
  /** Killed for running past the call timeout. */
  timedOut?: boolean;
  /** Killed because the caller stopped it. */
  aborted?: boolean;
}

/**
 * Why a CLI ended without an answer, in one plain line: the timeout, a stop,
 * its own error, or its last stderr line (else its exit code).
 */
export function failureDetail(name: string, result: RunResult, ownError?: string): string {
  if (result.timedOut) return `${name} took longer than ${Math.round(types.callTimeoutMs() / 60_000) || 1} min and was stopped. Try again, or ask for a smaller change.`;
  if (result.aborted) return "Stopped.";
  const last = result.stderr.trim().split("\n").pop()?.trim();
  return `${name} stopped without an answer: ${shorten(ownError || last || (result.code === null ? "it was ended from outside" : `exit code ${result.code}`), MAX_FAILURE_CHARS)}`;
}

/**
 * After a stop or timeout, how long a CLI gets to exit on SIGTERM before SIGKILL. Long enough for a
 * clean shutdown, short enough that Stop feels immediate.
 */
const KILL_GRACE_MS = 3_000;
/**
 * Once the CLI has exited, how long to wait for its output pipes to close. Processes it started
 * (a tool's shell, an MCP server) can inherit the pipes and keep them open long after it is gone;
 * the call must still end.
 */
const PIPE_DRAIN_MS = 1_000;

/**
 * Spawns a CLI, feeds it stdin, streams stdout lines to `onLine`, and enforces the call timeout.
 * Resolves once the CLI has exited, even when something it started still holds its output open.
 */
export function run(
  bin: string,
  args: string[],
  input: string,
  cwd: string,
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(bin, args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    let drainTimer: NodeJS.Timeout | undefined;
    const kill = () => {
      child.kill("SIGTERM");
      killTimer ??= setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), KILL_GRACE_MS);
    };
    const timer = setTimeout(() => ((timedOut = true), kill()), types.callTimeoutMs());
    const abort = () => ((aborted = true), kill());
    signal?.addEventListener("abort", abort, { once: true });
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(drainTimer);
      signal?.removeEventListener("abort", abort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ stdout, stderr, code, timedOut, aborted });
    };
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      stdout += `${line}\n`;
      onLine(line);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      reject(new types.ProviderError(`${bin} could not start: ${err.message}`));
    });
    child.on("exit", (code) => {
      drainTimer = setTimeout(() => finish(code), PIPE_DRAIN_MS);
    });
    child.on("close", (code) => finish(code));
    if (signal?.aborted) abort();
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

/** Turns a Claude Code tool call into an activity line, or undefined for tools not worth showing. */
export function claudeActivity(name: string, input: Record<string, unknown>): string | undefined {
  const s = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  switch (name) {
    case "WebSearch":
      return `Searching: ${shorten(s("query"))}`;
    case "WebFetch":
      return readingUrl(s("url"));
    case "Read":
      return `Reading ${shorten(path.basename(s("file_path")))}`;
    case "Grep":
      return `Searching code for ${shorten(s("pattern"))}`;
    case "Glob":
      return `Listing ${shorten(s("pattern"))}`;
    default:
      return undefined;
  }
}

export class ClaudeCliProvider implements types.Provider {
  id = "claude-cli" as const;
  label = "Claude Code (signed-in CLI)";
  webSearch = true;

  constructor(
    private bin = process.env.HOWBOOK_CLAUDE_BIN ?? "claude",
    private model = process.env.HOWBOOK_CLAUDE_MODEL ?? "sonnet",
  ) {}

  available(): Promise<types.Availability> {
    return checkVersion(this.bin);
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    const tools: string[] = [];
    if (options.tools?.web) tools.push("WebSearch", "WebFetch");
    if (options.tools?.repoRoot) tools.push("Read", "Grep", "Glob");
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      this.model,
      "--system-prompt",
      options.system,
      "--tools",
      tools.join(","),
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ];
    if (tools.length) args.push("--allowedTools", tools.join(","));
    const cwd = options.tools?.repoRoot ?? os.tmpdir();
    let finalText: string | undefined;
    let cost = 0;
    let errorText: string | undefined;
    const result = await run(
      this.bin,
      args,
      options.prompt,
      cwd,
      (line) => {
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (event.type === "assistant") {
          const content = (event.message as { content?: unknown[] } | undefined)?.content ?? [];
          for (const part of content as Array<Record<string, unknown>>) {
            if (part.type === "tool_use") {
              const activity = claudeActivity(String(part.name), (part.input as Record<string, unknown>) ?? {});
              if (activity) options.onActivity?.(activity);
            }
          }
        } else if (event.type === "result") {
          cost = typeof event.total_cost_usd === "number" ? event.total_cost_usd : 0;
          if (event.is_error) errorText = String(event.result ?? "Claude Code reported an error");
          else finalText = typeof event.result === "string" ? event.result : "";
        }
      },
      options.signal,
    );
    if (errorText) throw new types.ProviderError(`Claude Code: ${shorten(errorText)}`);
    if (finalText === undefined) throw new types.ProviderError(failureDetail("Claude Code", result));
    return { text: finalText, costUsd: cost };
  }
}

/**
 * The reason Codex gives when a turn fails ("You've hit your usage limit…"), from an
 * `error` or `turn.failed` JSONL event; undefined for any other event.
 */
export function codexError(event: Record<string, unknown>): string | undefined {
  const message = event.type === "error" ? event.message : event.type === "turn.failed" ? (event.error as { message?: unknown } | undefined)?.message : undefined;
  return typeof message === "string" && message.trim() ? message.trim() : undefined;
}

/** Turns a Codex JSONL event into an activity line, or undefined. */
export function codexActivity(event: Record<string, unknown>): string | undefined {
  if (event.type !== "item.started" && event.type !== "item.completed") return undefined;
  const item = (event.item ?? {}) as Record<string, unknown>;
  if (item.type === "web_search") {
    // Codex starts a search with an empty query and fills it in (or a page it opened) on completion.
    const action = (item.action ?? {}) as Record<string, unknown>;
    const query = String(item.query || action.query || "").trim();
    const url = typeof action.url === "string" ? action.url : "";
    if (event.type === "item.started") return query ? `Searching: ${shorten(query)}` : "Searching the web";
    if (/^https?:\/\//.test(url)) return readingUrl(url);
    return query ? `Searching: ${shorten(query)}` : undefined;
  }
  if (item.type === "command_execution" && event.type === "item.started") {
    return `Running ${shorten(String(item.command ?? ""))}`;
  }
  return undefined;
}

export class CodexCliProvider implements types.Provider {
  id = "codex-cli" as const;
  label = "Codex (signed-in CLI)";
  webSearch = true;

  constructor(
    private bin = process.env.HOWBOOK_CODEX_BIN ?? "codex",
    private model = process.env.HOWBOOK_CODEX_MODEL,
  ) {}

  available(): Promise<types.Availability> {
    return checkVersion(this.bin);
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-codex-"));
    const outFile = path.join(outDir, "answer.txt");
    const args: string[] = [];
    if (options.tools?.web) args.push("--search");
    args.push("exec", "--json", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-o", outFile);
    if (this.model) args.push("-m", this.model);
    const cwd = options.tools?.repoRoot ?? outDir;
    args.push("-C", cwd, "-");
    const prompt = `${options.system}\n\n---\n\n${options.prompt}`;
    let ownError: string | undefined;
    try {
      const result = await run(
        this.bin,
        args,
        prompt,
        cwd,
        (line) => {
          try {
            const event = JSON.parse(line) as Record<string, unknown>;
            ownError = codexError(event) ?? ownError;
            const activity = codexActivity(event);
            if (activity) options.onActivity?.(activity);
          } catch {
            // Non-JSON lines are banners; nothing to show.
          }
        },
        options.signal,
      );
      if (!fs.existsSync(outFile)) throw new types.ProviderError(failureDetail("Codex", result, ownError));
      return { text: fs.readFileSync(outFile, "utf8"), costUsd: 0 };
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
}

/**
 * Longest prompt passed as a command-line argument. Linux caps one argument at
 * 128 KiB; past this the prompt goes in a file the model reads with `view`.
 */
export const COPILOT_ARG_PROMPT_BYTES = 100_000;
/** Name given to HowBook's own Copilot runs, so the session picker can leave them out. */
export const COPILOT_RUN_NAME = "HowBook model call";

/** Turns a Copilot CLI tool call into an activity line, or undefined for tools not worth showing. */
export function copilotActivity(name: string, args: Record<string, unknown>): string | undefined {
  const s = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
  switch (name) {
    case "web_search":
      return `Searching: ${shorten(s("query"))}`;
    case "web_fetch":
      return readingUrl(s("url"));
    case "view":
      return `Reading ${shorten(path.basename(s("path")))}`;
    case "grep":
      return `Searching code for ${shorten(s("pattern"))}`;
    case "glob":
      return `Listing ${shorten(s("pattern"))}`;
    default:
      return undefined;
  }
}

/** What a Copilot CLI JSONL run produced: the final answer, the session it made, and any error. */
export interface CopilotRun {
  text?: string;
  sessionId?: string;
  error?: string;
}

/**
 * Folds Copilot CLI `--output-format json` events into the run's outcome. The
 * answer is the last assistant message marked final_answer, else the last
 * assistant message that asked for no tools.
 */
export function copilotOutcome(events: Array<Record<string, unknown>>): CopilotRun {
  const out: CopilotRun = {};
  let fallback: string | undefined;
  for (const e of events) {
    const data = (e.data ?? {}) as Record<string, unknown>;
    if (e.type === "assistant.message" && typeof data.content === "string" && data.content.trim()) {
      const asksTools = Array.isArray(data.toolRequests) && data.toolRequests.length > 0;
      if (data.phase === "final_answer") out.text = data.content;
      else if (!asksTools) fallback = data.content;
    } else if (e.type === "session.error" || e.type === "error") {
      out.error = String(data.message ?? data.error ?? "Copilot reported an error");
    } else if (e.type === "result") {
      if (typeof e.sessionId === "string") out.sessionId = e.sessionId;
      if (typeof e.exitCode === "number" && e.exitCode !== 0 && !out.error) out.error = `exit code ${e.exitCode}`;
    }
  }
  out.text ??= fallback;
  return out;
}

/**
 * A CLI that exits cleanly with no answer and no error of its own was cut off (a network blip):
 * one retry recovers it. More would hide a real outage behind minutes of waiting.
 */
export const EMPTY_ANSWER_RETRIES = 1;
/** Pause before that retry, so a brief outage has passed. */
export const EMPTY_ANSWER_RETRY_DELAY_MS = 5_000;

/** Whether a run ended the way a dropped connection ends it: exit 0, nothing said, nobody stopped it. */
export function droppedAnswer(result: RunResult, ownError?: string): boolean {
  return result.code === 0 && !result.timedOut && !result.aborted && !ownError && !result.stderr.trim();
}

export class CopilotCliProvider implements types.Provider {
  id = "copilot-cli" as const;
  label = "GitHub Copilot (signed-in CLI)";
  webSearch = true;
  /** Pause before retrying a dropped answer; tests set it to 0. */
  retryDelayMs = EMPTY_ANSWER_RETRY_DELAY_MS;

  constructor(
    private bin = process.env.HOWBOOK_COPILOT_BIN ?? "copilot",
    private model = process.env.HOWBOOK_COPILOT_MODEL,
    private home = process.env.COPILOT_HOME ?? path.join(os.homedir(), ".copilot"),
  ) {}

  available(): Promise<types.Availability> {
    return checkVersion(this.bin);
  }

  async complete(options: types.CompleteOptions, retries = EMPTY_ANSWER_RETRIES): Promise<types.CompleteResult> {
    const tools: string[] = [];
    if (options.tools?.web) tools.push("web_search", "web_fetch");
    if (options.tools?.repoRoot) tools.push("view", "grep", "glob");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-copilot-"));
    const cwd = options.tools?.repoRoot ?? scratch;
    let prompt = `${options.system}\n\n---\n\n${options.prompt}`;
    const extraDirs: string[] = [];
    if (Buffer.byteLength(prompt) > COPILOT_ARG_PROMPT_BYTES) {
      const file = path.join(scratch, "task.md");
      fs.writeFileSync(file, prompt);
      prompt = `Your full task is in the file ${file}. Read all of it with the view tool (it is long; read it in parts until the end), then do exactly what it says. Reply only as it asks.`;
      if (!tools.includes("view")) tools.push("view");
      extraDirs.push(scratch);
    }
    const args = [
      "-p",
      prompt,
      "--output-format",
      "json",
      "--no-custom-instructions",
      "--no-ask-user",
      "--no-auto-update",
      "--allow-all-tools",
      "-n",
      COPILOT_RUN_NAME,
      "-C",
      cwd,
      "--available-tools",
      ...tools,
    ];
    if (options.tools?.web) args.push("--allow-all-urls");
    for (const d of extraDirs) args.push("--add-dir", d);
    if (this.model) args.push("--model", this.model);
    const events: Array<Record<string, unknown>> = [];
    try {
      const result = await run(
        this.bin,
        args,
        "",
        cwd,
        (line) => {
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(line);
          } catch {
            return;
          }
          events.push(event);
          if (event.type === "tool.execution_start") {
            const data = (event.data ?? {}) as Record<string, unknown>;
            const activity = copilotActivity(String(data.toolName), (data.arguments as Record<string, unknown>) ?? {});
            if (activity) options.onActivity?.(activity);
          }
        },
        options.signal,
      );
      const outcome = copilotOutcome(events);
      // Like Claude's --no-session-persistence and Codex's --ephemeral: leave no session behind.
      if (outcome.sessionId && /^[\w-]+$/.test(outcome.sessionId)) {
        fs.rmSync(path.join(this.home, "session-state", outcome.sessionId), { recursive: true, force: true });
      }
      if (outcome.text === undefined) {
        if (retries > 0 && droppedAnswer(result, outcome.error) && !options.signal?.aborted) {
          fs.rmSync(scratch, { recursive: true, force: true });
          await new Promise((r) => setTimeout(r, this.retryDelayMs));
          return this.complete(options, retries - 1);
        }
        throw new types.ProviderError(failureDetail("GitHub Copilot", result, outcome.error));
      }
      return { text: outcome.text, costUsd: 0 };
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}
