/**
 * HTTP API providers (Anthropic Messages, OpenAI Responses). Web search uses
 * each vendor's hosted search tool; repository access runs the read-only
 * repo tools locally in a loop.
 */
import * as repoTools from "../repoTools";
import * as types from "./types";

/** Tool round-trips before giving up; research rarely needs more than a few dozen reads. */
const MAX_TOOL_ROUNDS = 40;
/** Hosted web searches per call: enough to cover a topic from several angles. */
const MAX_WEB_SEARCHES = 12;
/** Enough room for a full chapter of JSON. */
const MAX_OUTPUT_TOKENS = 16_000;

/** Prices in USD per million tokens, input and output, used for the cost shown on a book. */
const PRICE_PER_MTOK: Record<string, [number, number]> = {
  "claude-sonnet-5-5": [3, 15],
};

type FetchFn = typeof fetch;

async function postJson(fetchFn: FetchFn, url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(types.callTimeoutMs()),
  });
  const text = await res.text();
  if (!res.ok) throw new types.ProviderError(`${new URL(url).host} answered ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

export class AnthropicProvider implements types.Provider {
  id = "anthropic" as const;
  label = "Anthropic API";
  webSearch = true;

  constructor(
    private apiKey = process.env.ANTHROPIC_API_KEY,
    private model = process.env.HOWBOOK_ANTHROPIC_MODEL ?? "claude-sonnet-5-5",
    private fetchFn: FetchFn = fetch,
  ) {}

  async available(): Promise<types.Availability> {
    return this.apiKey ? { ok: true } : { ok: false, reason: "ANTHROPIC_API_KEY is not set" };
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    if (!this.apiKey) throw new types.ProviderError("ANTHROPIC_API_KEY is not set");
    const tools: unknown[] = [];
    if (options.tools?.web) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: MAX_WEB_SEARCHES });
    const root = options.tools?.repoRoot;
    if (root) {
      for (const t of repoTools.REPO_TOOLS) tools.push({ name: t.name, description: t.description, input_schema: t.parameters });
    }
    const messages: Array<{ role: string; content: unknown }> = [{ role: "user", content: options.prompt }];
    let inTok = 0;
    let outTok = 0;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await postJson(
        this.fetchFn,
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
        { model: this.model, max_tokens: MAX_OUTPUT_TOKENS, system: options.system, messages, tools: tools.length ? tools : undefined },
        options.signal,
      );
      const usage = (res.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
      inTok += usage.input_tokens ?? 0;
      outTok += usage.output_tokens ?? 0;
      const content = (res.content ?? []) as Array<Record<string, unknown>>;
      const toolResults: unknown[] = [];
      for (const part of content) {
        if (part.type === "server_tool_use" && part.name === "web_search") {
          options.onActivity?.(`Searching: ${String((part.input as { query?: string })?.query ?? "")}`);
        }
        if (part.type === "tool_use" && root) {
          const input = (part.input ?? {}) as Record<string, unknown>;
          options.onActivity?.(`${part.name} ${String(input.path ?? input.pattern ?? "")}`.trim());
          toolResults.push({ type: "tool_result", tool_use_id: part.id, content: repoTools.runRepoTool(root, String(part.name), input) });
        }
      }
      if (res.stop_reason === "tool_use" && toolResults.length) {
        messages.push({ role: "assistant", content }, { role: "user", content: toolResults });
        continue;
      }
      if (res.stop_reason === "pause_turn") {
        messages.push({ role: "assistant", content });
        continue;
      }
      const text = content.filter((p) => p.type === "text").map((p) => String(p.text)).join("");
      const [pin, pout] = PRICE_PER_MTOK[this.model] ?? [0, 0];
      return { text, costUsd: (inTok * pin + outTok * pout) / 1e6 };
    }
    throw new types.ProviderError(`the model used more than ${MAX_TOOL_ROUNDS} tool rounds without answering`);
  }
}

export class OpenAIProvider implements types.Provider {
  id = "openai" as const;
  label = "OpenAI API";
  webSearch = true;

  constructor(
    private apiKey = process.env.OPENAI_API_KEY,
    private model = process.env.HOWBOOK_OPENAI_MODEL ?? "gpt-6.2-astra",
    private baseUrl = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
    private fetchFn: FetchFn = fetch,
  ) {}

  async available(): Promise<types.Availability> {
    return this.apiKey ? { ok: true } : { ok: false, reason: "OPENAI_API_KEY is not set" };
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    if (!this.apiKey) throw new types.ProviderError("OPENAI_API_KEY is not set");
    const tools: unknown[] = [];
    if (options.tools?.web) tools.push({ type: "web_search" });
    const root = options.tools?.repoRoot;
    if (root) {
      for (const t of repoTools.REPO_TOOLS) tools.push({ type: "function", name: t.name, description: t.description, parameters: t.parameters });
    }
    let input: unknown[] = [{ role: "user", content: options.prompt }];
    let previousId: string | undefined;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await postJson(
        this.fetchFn,
        `${this.baseUrl}/responses`,
        { authorization: `Bearer ${this.apiKey}` },
        {
          model: this.model,
          instructions: options.system,
          input,
          tools: tools.length ? tools : undefined,
          previous_response_id: previousId,
          max_output_tokens: MAX_OUTPUT_TOKENS,
        },
        options.signal,
      );
      previousId = String(res.id);
      const output = (res.output ?? []) as Array<Record<string, unknown>>;
      const calls = output.filter((o) => o.type === "function_call");
      for (const o of output) {
        if (o.type === "web_search_call") options.onActivity?.("Searching the web");
      }
      if (calls.length && root) {
        input = calls.map((c) => {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(String(c.arguments ?? "{}"));
          } catch {
            // Bad arguments: run with none, the tool will say what is missing.
          }
          options.onActivity?.(`${c.name} ${String(args.path ?? args.pattern ?? "")}`.trim());
          return { type: "function_call_output", call_id: c.call_id, output: repoTools.runRepoTool(root, String(c.name), args) };
        });
        continue;
      }
      const text =
        typeof res.output_text === "string"
          ? res.output_text
          : output
              .filter((o) => o.type === "message")
              .flatMap((o) => (o.content as Array<Record<string, unknown>>) ?? [])
              .filter((c) => c.type === "output_text")
              .map((c) => String(c.text))
              .join("");
      return { text, costUsd: 0 };
    }
    throw new types.ProviderError(`the model used more than ${MAX_TOOL_ROUNDS} tool rounds without answering`);
  }
}
