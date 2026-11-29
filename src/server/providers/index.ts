/** The provider registry: which model backends exist and which one to use. */
import * as api from "./api";
import * as cli from "./cli";
import * as mock from "./mock";
import * as types from "./types";

/** Order tried when the user has not picked one: a signed-in CLI needs no key. */
const PREFERENCE: types.ProviderId[] = ["claude-cli", "codex-cli", "copilot-cli", "anthropic", "openai"];

let registry: Map<types.ProviderId, types.Provider> | undefined;

/** Every known provider, created once. Tests can replace them with `setProviders`. */
export function all(): Map<types.ProviderId, types.Provider> {
  if (!registry) {
    registry = new Map<types.ProviderId, types.Provider>([
      ["claude-cli", new cli.ClaudeCliProvider()],
      ["codex-cli", new cli.CodexCliProvider()],
      ["copilot-cli", new cli.CopilotCliProvider()],
      ["anthropic", new api.AnthropicProvider()],
      ["openai", new api.OpenAIProvider()],
    ]);
    if (process.env.HOWBOOK_PROVIDER === "mock") registry.set("mock", new mock.MockProvider());
  }
  return registry;
}

/** Replaces the registry (tests and the mock mode use this). */
export function setProviders(providers: types.Provider[]): void {
  registry = new Map(providers.map((p) => [p.id, p]));
}

export interface ProviderStatus {
  id: types.ProviderId;
  label: string;
  ok: boolean;
  reason?: string;
}

/** Availability of every provider, in preference order. */
export async function statuses(): Promise<ProviderStatus[]> {
  const list = [...all().values()].sort((a, b) => rank(a.id) - rank(b.id));
  return Promise.all(
    list.map(async (p) => {
      const a = await p.available();
      return { id: p.id, label: p.label, ok: a.ok, reason: a.reason };
    }),
  );
}

function rank(id: types.ProviderId): number {
  const i = PREFERENCE.indexOf(id);
  return i < 0 ? PREFERENCE.length : i;
}

/**
 * The provider to use: the requested one, else HOWBOOK_PROVIDER, else the first available.
 *
 * @throws ProviderError when the requested one is unknown or nothing is available.
 */
export async function pick(requested?: string): Promise<types.Provider> {
  const wanted = requested || process.env.HOWBOOK_PROVIDER;
  if (wanted) {
    const p = all().get(wanted as types.ProviderId);
    if (!p) throw new types.ProviderError(`unknown provider "${wanted}"`);
    return p;
  }
  for (const s of await statuses()) {
    if (s.ok) return all().get(s.id)!;
  }
  throw new types.ProviderError(
    "No model is available. Install and sign in to Claude Code, Codex or GitHub Copilot CLI, or set ANTHROPIC_API_KEY or OPENAI_API_KEY.",
  );
}
