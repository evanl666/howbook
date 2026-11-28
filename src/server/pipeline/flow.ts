/**
 * Flow: one animated diagram on its own. Made by a model from a question, or
 * without a model from Mermaid text or a real trace; then narrated or edited.
 */
import * as z from "zod";
import * as mermaid from "../../shared/mermaid";
import * as schema from "../../shared/schema";
import * as trace from "../../shared/trace";
import * as providers from "../providers/index";
import * as types from "../providers/types";
import * as store from "../store";
import * as blocks from "./blocks";
import * as generate from "./generate";
import * as prompts from "./prompts";

const FlowReply = z.object({
  title: z.string().min(1),
  intro: z.string().default(""),
  sources: z
    .array(z.object({ id: z.coerce.string(), title: z.coerce.string(), url: z.string().nullish(), publisher: z.string().nullish(), excerpt: z.string().nullish() }))
    .default([]),
  scene: z.unknown(),
});

const NarrateReply = z.object({
  title: z.string().optional(),
  intro: z.string().default(""),
  actors: z.array(z.object({ id: z.coerce.string(), note: z.string().optional() })).default([]),
  steps: z
    .array(
      z.object({
        id: z.coerce.string(),
        narration: z.string().min(1),
        payload: z.string().nullish(),
        state: z.array(schema.StateChange).nullish(),
      }),
    )
    .min(1),
});

function now(): string {
  return new Date().toISOString();
}

function log(id: string, text: string): void {
  store.flows.update(id, (f) => {
    f.progress.push({ at: now(), text });
  });
}

/** Checks one raw scene the way chapter scenes are checked. */
export function checkScene(raw: unknown, sourceIds: Set<string>): { scene?: schema.Scene; fatal: string[] } {
  const n = blocks.normalizeBlocks([{ type: "scene", scene: raw }], { sourceIds });
  const block = n.blocks[0];
  return { scene: block?.type === "scene" ? block.scene : undefined, fatal: n.fatal };
}

function blank(origin: schema.FlowOrigin, prompt: string, extra: Partial<schema.Flow> = {}): schema.Flow {
  return {
    id: blocks.newId("flow"),
    schemaVersion: 1,
    origin,
    prompt,
    title: prompt.slice(0, 80) || "Untitled flow",
    intro: "",
    status: "working",
    progress: [],
    sources: [],
    level: "intermediate",
    language: "auto",
    provider: "",
    costUsd: 0,
    createdAt: now(),
    updatedAt: now(),
    ...extra,
  };
}

export interface NewFlow {
  prompt: string;
  level?: schema.Level;
  language?: string;
  web?: boolean;
  provider?: string;
}

/**
 * Starts a model-made flow for a question.
 *
 * @throws Error on an empty question or when no provider is available.
 */
export async function fromPrompt(input: NewFlow): Promise<schema.Flow> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Say what you want to see.");
  const provider = await providers.pick(input.provider);
  const web = (input.web ?? true) && provider.webSearch;
  const flow = store.flows.save(
    blank("ai", prompt, {
      level: input.level ?? "intermediate",
      language: prompts.resolveLanguage(input.language, prompt),
      provider: provider.id,
      progress: [{ at: now(), text: `Started with ${provider.label}` }],
    }),
  );
  void runAi(flow.id, provider, async (onActivity) => {
    const { value, costUsd } = await generate.callJson<{ reply: z.infer<typeof FlowReply>; scene: schema.Scene }>({
      provider,
      prompt: prompts.flowPrompt({ request: prompt, level: flow.level, knows: "", language: flow.language, web }),
      tools: { web },
      onActivity,
      check: (raw) => {
        const reply = FlowReply.safeParse(raw);
        if (!reply.success) return { fatal: ['reply must be {"title","intro","sources","scene"}'] };
        const checked = checkScene(reply.data.scene, new Set(reply.data.sources.map((s) => s.id)));
        return { value: checked.scene ? { reply: reply.data, scene: checked.scene } : undefined, fatal: checked.fatal };
      },
    });
    return (f) => {
      f.title = value.reply.title;
      f.intro = value.reply.intro;
      f.sources = value.reply.sources.map((s) => ({
        id: s.id,
        title: s.title,
        url: s.url ?? undefined,
        publisher: s.publisher ?? undefined,
        excerpt: s.excerpt ?? undefined,
        kind: "web" as const,
      }));
      f.scene = value.scene;
      f.costUsd += costUsd;
    };
  });
  return flow;
}

/**
 * Makes a flow from Mermaid text, with no model call.
 *
 * @throws MermaidError when the text is not a supported diagram.
 */
export function fromMermaid(text: string): schema.Flow {
  const scene = mermaid.parseMermaid(text);
  const checked = checkScene(scene, new Set());
  if (!checked.scene) throw new mermaid.MermaidError(checked.fatal[0] ?? "The diagram could not be used.");
  return store.flows.save(blank("mermaid", text, { title: checked.scene.title, scene: checked.scene, status: "ready" }));
}

/**
 * Makes a flow from a real trace (HAR, OTLP JSON or Jaeger JSON), with no model call.
 *
 * @throws TraceError when the file is not a supported trace; SyntaxError when it is not JSON.
 */
export function fromTrace(text: string): schema.Flow {
  const { scene, origin } = trace.traceToScene(JSON.parse(text));
  const checked = checkScene(scene, new Set());
  if (!checked.scene) throw new trace.TraceError(checked.fatal[0] ?? "The trace could not be used.");
  return store.flows.save(blank(origin, "", { title: checked.scene.title, intro: checked.scene.caption ?? "", scene: checked.scene, status: "ready" }));
}

/**
 * Makes a flow from scene JSON (the format HowBook exports), with no model call.
 *
 * @throws Error when the JSON is not a valid scene.
 */
export function fromJson(text: string): schema.Flow {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const checked = checkScene(raw.scene ?? raw, new Set());
  if (!checked.scene) throw new Error(checked.fatal[0] ?? "Not a valid scene.");
  return store.flows.save(blank("json", "", { title: checked.scene.title, scene: checked.scene, status: "ready" }));
}

/**
 * Asks a model to write teaching narration for an imported flow, keeping its structure.
 *
 * @throws Error when the flow does not exist, has no scene, or is busy.
 */
export async function narrate(id: string, opts: { provider?: string; level?: schema.Level; language?: string } = {}): Promise<schema.Flow> {
  const flow = store.flows.get(id);
  if (!flow?.scene) throw new Error("Nothing to narrate.");
  if (flow.status === "working") throw new Error("This flow is busy.");
  const provider = await providers.pick(opts.provider || flow.provider || undefined);
  const scene = flow.scene;
  const level = opts.level ?? flow.level;
  const language = opts.language ?? flow.language;
  const started = store.flows.update(id, (f) => {
    f.status = "working";
    f.error = undefined;
    f.provider = provider.id;
    f.progress.push({ at: now(), text: "Writing the narration" });
  });
  const context = { ai: "", json: "", mermaid: "from a Mermaid diagram", har: "from a real browser HAR recording", otel: "from a real OpenTelemetry trace" }[flow.origin];
  void runAi(id, provider, async (onActivity) => {
    const stepIds = new Set([...scene.steps, ...(scene.branches ?? []).flatMap((b) => b.steps)].map((s) => s.id));
    const { value, costUsd } = await generate.callJson({
      provider,
      prompt: prompts.narratePrompt({ scene: JSON.stringify(scene), context, level, language }),
      onActivity,
      check: (raw) => {
        const r = NarrateReply.safeParse(raw);
        if (!r.success) return { fatal: ['reply must be {"title","intro","actors","steps"}'] };
        const missing = [...stepIds].filter((s) => !r.data.steps.some((x) => x.id === s));
        return { value: r.data, fatal: missing.length > stepIds.size / 2 ? [`narration is missing for steps: ${missing.join(", ")}`] : [] };
      },
    });
    return (f) => {
      if (!f.scene) return;
      const byId = new Map(value.steps.map((s) => [s.id, s]));
      const actorIds = new Set(f.scene.actors.map((a) => a.id));
      const apply = (s: schema.Step): schema.Step => {
        const n = byId.get(s.id);
        if (!n) return s;
        return {
          ...s,
          narration: n.narration,
          payload: s.payload ?? (n.payload ? n.payload.slice(0, schema.MAX_PAYLOAD_CHARS) : undefined),
          state: n.state?.filter((c) => actorIds.has(c.actor)) ?? s.state,
        };
      };
      f.scene = {
        ...f.scene,
        title: value.title || f.scene.title,
        actors: f.scene.actors.map((a) => ({ ...a, note: value.actors.find((x) => x.id === a.id)?.note ?? a.note })),
        steps: f.scene.steps.map(apply),
        branches: f.scene.branches?.map((b) => ({ ...b, steps: b.steps.map(apply) })),
      };
      f.title = value.title || f.title;
      f.intro = value.intro || f.intro;
      f.costUsd += costUsd;
    };
  });
  return started;
}

/**
 * Changes a flow's scene by an instruction ("add a cache-miss branch").
 *
 * @throws Error on an empty instruction, a missing scene, or a busy flow.
 */
export async function edit(id: string, instruction: string, providerId?: string): Promise<schema.Flow> {
  const text = instruction.trim();
  if (!text) throw new Error("Say what to change.");
  const flow = store.flows.get(id);
  if (!flow?.scene) throw new Error("Nothing to edit.");
  if (flow.status === "working") throw new Error("This flow is busy.");
  const provider = await providers.pick(providerId || flow.provider || undefined);
  const scene = flow.scene;
  const started = store.flows.update(id, (f) => {
    f.status = "working";
    f.error = undefined;
    f.provider = provider.id;
    f.progress.push({ at: now(), text: `Changing: ${text}` });
  });
  void runAi(id, provider, async (onActivity) => {
    const sourceIds = new Set(flow.sources.map((s) => s.id));
    const { value, costUsd } = await generate.callJson({
      provider,
      prompt: prompts.editScenePrompt({ scene: JSON.stringify(scene), instruction: text, language: flow.language }),
      onActivity,
      check: (raw) => {
        const r = z.object({ title: z.string().optional(), intro: z.string().optional(), scene: z.unknown() }).safeParse(raw);
        if (!r.success) return { fatal: ['reply must be {"title","intro","scene"}'] };
        const checked = checkScene(r.data.scene, sourceIds);
        return { value: checked.scene ? { ...r.data, scene: checked.scene } : undefined, fatal: checked.fatal };
      },
    });
    return (f) => {
      f.scene = value.scene;
      if (value.title) f.title = value.title;
      if (value.intro) f.intro = value.intro;
      f.costUsd += costUsd;
    };
  });
  return started;
}

async function runAi(
  id: string,
  provider: types.Provider,
  work: (onActivity: (t: string) => void) => Promise<(f: schema.Flow) => void>,
): Promise<void> {
  try {
    const apply = await work((t) => log(id, t));
    store.flows.update(id, (f) => {
      apply(f);
      f.status = "ready";
      f.progress.push({ at: now(), text: "Ready" });
    });
  } catch (e) {
    store.flows.update(id, (f) => {
      // An edit or narration that fails leaves the earlier scene playable.
      f.status = f.scene ? "ready" : "error";
      f.error = (e as Error).message;
      f.progress.push({ at: now(), text: `Failed with ${provider.label}: ${(e as Error).message}` });
    });
  }
}
