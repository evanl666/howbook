/**
 * Model providers. Every provider takes a system prompt and a user prompt and
 * returns the model's final text; some can also search the web or read a
 * repository on their own.
 */

/** Read-only capabilities a call may use. */
export interface ToolAccess {
  /** Let the model search and fetch web pages. */
  web?: boolean;
  /** Let the model list, read and grep files under this directory (read-only). */
  repoRoot?: string;
}

export interface CompleteOptions {
  system: string;
  prompt: string;
  tools?: ToolAccess;
  /** Called with short human-readable activity lines ("Searching: tls 1.3 handshake"). */
  onActivity?: (text: string) => void;
  signal?: AbortSignal;
}

export interface CompleteResult {
  text: string;
  costUsd: number;
}

export interface Availability {
  ok: boolean;
  /** Why it is not usable, in one plain line. */
  reason?: string;
}

export interface Provider {
  id: ProviderId;
  label: string;
  /** Whether the provider can search the web itself. */
  webSearch: boolean;
  available(): Promise<Availability>;
  complete(options: CompleteOptions): Promise<CompleteResult>;
}

export type ProviderId = "claude-cli" | "codex-cli" | "copilot-cli" | "anthropic" | "openai" | "mock";

/** A model call can take minutes when it researches; past this it is treated as stuck. */
export const CALL_TIMEOUT_MS = 12 * 60 * 1000;

/** The call timeout in force: CALL_TIMEOUT_MS, or $HOWBOOK_CALL_TIMEOUT_MS (tests use a short one). */
export function callTimeoutMs(): number {
  const n = Number(process.env.HOWBOOK_CALL_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : CALL_TIMEOUT_MS;
}

export class ProviderError extends Error {}
