/**
 * Mermaid to scene: a `sequenceDiagram` or a simple `flowchart`/`graph` becomes
 * a playable scene with no model call. `alt`/`opt`/`else` blocks become branches.
 */
import * as schema from "./schema";

export class MermaidError extends Error {}

/** Guesses an actor kind from its name, so the stage shows a fitting icon. */
export function guessKind(name: string): schema.ActorKind {
  const n = name.toLowerCase();
  const rules: [RegExp, schema.ActorKind][] = [
    [/\b(user|person|customer|human|alice|bob|you)\b/, "user"],
    [/browser|frontend|web ?app|spa|chrome/, "browser"],
    [/mobile|ios|android|phone|app\b/, "mobile"],
    [/client|cli\b|sdk/, "client"],
    [/gateway|proxy|load ?balancer|nginx|ingress|cdn|edge/, "gateway"],
    [/auth|idp|oauth|login|identity|sso|keycloak|okta/, "auth"],
    [/postgres|mysql|database|\bdb\b|sql|mongo|dynamo/, "database"],
    [/redis|cache|memcache/, "cache"],
    [/queue|kafka|rabbit|sqs|pub ?sub|broker|stream/, "queue"],
    [/s3|bucket|storage|blob|disk|file/, "storage"],
    [/worker|job|cron|consumer/, "worker"],
    [/llm|model|gpt|claude|gemini|openai|anthropic/, "model"],
    [/lambda|function|handler/, "function"],
    [/stripe|github|google|slack|twilio|external|third/, "external"],
    [/server|api|backend|service|svc/, "server"],
  ];
  for (const [re, kind] of rules) if (re.test(n)) return kind;
  return "service";
}

function actorId(name: string): string {
  return name.trim().replace(/[^A-Za-z0-9_\u4e00-\u9fff-]+/g, "_") || "actor";
}

/** Arrow → step kind: dashed arrows are replies, `-x` is a failure, `-)` is fire-and-forget. */
function arrowKind(arrow: string): schema.StepKind {
  if (arrow.includes("x")) return "error";
  if (arrow.includes(")")) return "async";
  if (arrow.startsWith("--")) return "response";
  return "request";
}

const MESSAGE = /^([^-<>:+\s][^:]*?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([+-]?)\s*([^:]+?)\s*:\s*(.*)$/;
const PARTICIPANT = /^(participant|actor)\s+("?)(.+?)\2(?:\s+as\s+(.+))?$/i;
const NOTE = /^note\s+(?:over|left of|right of)\s+([^:]+):\s*(.*)$/i;

interface Frame {
  kind: "alt" | "opt" | "loop" | "par" | "critical" | "break" | "rect";
  label: string;
  /** Steps that belong to the first section (alt/opt) or the whole block. */
  forkAfter?: string;
  current?: schema.Branch;
  branches: schema.Branch[];
}

/**
 * Parses a Mermaid sequence diagram or flowchart into a scene.
 *
 * @param source - Mermaid text. A leading ```mermaid fence is accepted.
 * @param title - Scene title when the diagram has none; by default its actors in order ("User → Browser → API").
 * @throws MermaidError when the text is empty, is another diagram type, or has no messages.
 */
export function parseMermaid(source: string, title?: string): schema.Scene {
  const scene = parseAny(source, title ?? "");
  return scene.title ? scene : { ...scene, title: actorTitle(scene) };
}

/** Most actors named in a derived title before it gets too long to read. */
const TITLE_ACTORS = 4;

function actorTitle(scene: schema.Scene): string {
  const names = scene.actors.map((a) => a.label);
  return names.slice(0, TITLE_ACTORS).join(" → ") + (names.length > TITLE_ACTORS ? " → …" : "");
}

function parseAny(source: string, title: string): schema.Scene {
  const lines = source
    .replace(/^```(?:mermaid)?\s*$/gim, "")
    .split("\n")
    .map((l) => l.replace(/%%.*$/, "").trim())
    .filter(Boolean);
  if (lines.length === 0) throw new MermaidError("The diagram is empty.");
  const header = lines[0]!.toLowerCase();
  if (header.startsWith("sequencediagram")) return parseSequence(lines.slice(1), title);
  if (/^(flowchart|graph)\b/.test(header)) return parseFlowchart(lines.slice(1), title, header);
  throw new MermaidError("Only Mermaid sequenceDiagram and flowchart/graph are supported.");
}

function parseSequence(lines: string[], fallbackTitle: string): schema.Scene {
  const actors = new Map<string, schema.Actor>();
  const ensure = (raw: string, label?: string, kind?: schema.ActorKind): string => {
    const id = actorId(raw);
    if (!actors.has(id)) actors.set(id, { id, label: (label ?? raw).trim(), kind: kind ?? guessKind(label ?? raw) });
    return id;
  };
  let title = fallbackTitle;
  const steps: schema.Step[] = [];
  const frames: Frame[] = [];
  const allBranches: schema.Branch[] = [];
  let n = 0;
  const target = (): schema.Step[] => {
    const top = frames[frames.length - 1];
    return top?.current ? top.current.steps : steps;
  };
  const lastStep = (): schema.Step | undefined => {
    const t = target();
    return t[t.length - 1] ?? steps[steps.length - 1];
  };

  for (const line of lines) {
    let m: RegExpExecArray | null;
    if (/^title\b/i.test(line)) {
      title = line.replace(/^title\s*:?\s*/i, "");
    } else if ((m = PARTICIPANT.exec(line))) {
      const isActor = m[1]!.toLowerCase() === "actor";
      ensure(m[3]!, m[4], isActor ? "user" : undefined);
    } else if ((m = MESSAGE.exec(line))) {
      const from = ensure(m[1]!);
      const to = ensure(m[4]!);
      const text = m[5]!.trim() || "message";
      n++;
      target().push({
        id: `s${n}`,
        from,
        to,
        label: text.length > schema.MAX_LABEL_CHARS ? `${text.slice(0, schema.MAX_LABEL_CHARS - 1)}…` : text,
        narration: text,
        kind: from === to ? "internal" : arrowKind(m[2]!),
      });
    } else if ((m = NOTE.exec(line))) {
      const step = lastStep();
      const who = actorId(m[1]!.split(",")[0]!);
      if (step && actors.has(who)) {
        step.state = [...(step.state ?? []), { actor: who, text: m[2]!.replace(/<br\s*\/?>/gi, " ") }];
      }
    } else if (/^(alt|opt)\b/i.test(line)) {
      const kind = line.slice(0, 3).toLowerCase() === "alt" ? "alt" : "opt";
      const label = line.replace(/^(alt|opt)\s*/i, "") || kind;
      const frame: Frame = { kind, label, forkAfter: steps[steps.length - 1]?.id, branches: [] };
      // The first section plays on the main path; later `else` sections become branches.
      frames.push(frame);
      if (kind === "opt") {
        // An optional block: the main path skips it, a branch plays it.
        frame.current = { id: `b${allBranches.length + frame.branches.length + 1}`, label, forkAfter: frame.forkAfter ?? "", steps: [] };
      }
    } else if (/^else\b/i.test(line)) {
      const frame = frames[frames.length - 1];
      if (frame?.kind === "alt") {
        if (frame.current) frame.branches.push(frame.current);
        frame.current = {
          id: `b${allBranches.length + frame.branches.length + 1}`,
          label: line.replace(/^else\s*/i, "") || "otherwise",
          forkAfter: frame.forkAfter ?? "",
          steps: [],
        };
      }
    } else if (/^(loop|par|critical|break|rect|and)\b/i.test(line)) {
      // Kept on the main path; their bodies are ordinary steps.
      if (!/^and\b/i.test(line)) frames.push({ kind: "loop", label: line, branches: [] });
    } else if (/^end\b/i.test(line)) {
      const frame = frames.pop();
      if (!frame) continue;
      if (frame.current) frame.branches.push(frame.current);
      const rejoin = steps.length; // index of the next main step, set below when it appears
      for (const b of frame.branches) {
        if (b.steps.length && b.forkAfter) {
          allBranches.push(b);
          (b as schema.Branch & { _rejoinIndex?: number })._rejoinIndex = rejoin;
        }
      }
    } else if (/^(autonumber|activate|deactivate|box|create|destroy|links?)\b/i.test(line)) {
      // Presentation-only lines.
    }
  }
  if (actors.size === 0 || steps.length === 0) throw new MermaidError("No messages found (expected lines like `A->>B: hello`).");

  const branches = allBranches.map((b) => {
    const idx = (b as schema.Branch & { _rejoinIndex?: number })._rejoinIndex;
    const { _rejoinIndex: _drop, ...clean } = b as schema.Branch & { _rejoinIndex?: number };
    return { ...clean, rejoinAt: idx !== undefined ? steps[idx]?.id : undefined };
  });
  return {
    id: "mermaid",
    title,
    layout: "sequence",
    actors: [...actors.values()],
    steps,
    branches: branches.length ? branches : undefined,
  };
}

const NODE = /([A-Za-z0-9_]+)\s*(\[\[?|\(\(?|\{\{?|\[\(|\[\/|>)?([^\]\)\}]*)?(\]\]?|\)\)?|\}\}?|\)\]|\/\])?/;
const EDGE = /^(.+?)\s*(-->|---|-.->|==>|--[^->]*-->|-\.[^.]*\.->|==[^=]*==>)\s*(?:\|([^|]*)\|\s*)?(.+)$/;

function parseFlowchart(lines: string[], title: string, header: string): schema.Scene {
  const actors = new Map<string, schema.Actor>();
  const node = (raw: string): string => {
    const m = NODE.exec(raw.trim());
    const id = m?.[1] ?? actorId(raw);
    const label = (m?.[3] ?? "").replace(/^["']|["']$/g, "").trim();
    const shape = m?.[2] ?? "";
    const existing = actors.get(id);
    if (!existing) {
      const kind = shape === "[(" ? "database" : shape.startsWith("((") ? "concept" : guessKind(label || id);
      actors.set(id, { id, label: label || id, kind });
    } else if (label && existing.label === id) {
      existing.label = label;
      existing.kind = shape === "[(" ? "database" : guessKind(label);
    }
    return id;
  };
  const steps: schema.Step[] = [];
  for (const line of lines) {
    if (/^(subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i.test(line)) continue;
    let rest = line.replace(/;$/, "");
    let m = EDGE.exec(rest);
    if (!m) {
      if (NODE.test(rest)) node(rest);
      continue;
    }
    // Chains like A --> B --> C.
    while (m) {
      const from = node(m[1]!);
      const inline = /--\s*([^->|]+?)\s*-->/.exec(m[2]!)?.[1];
      const label = (m[3] ?? inline ?? "").trim();
      const next = EDGE.exec(m[4]!);
      const toRaw = next ? next[1]! : m[4]!;
      const to = node(toRaw);
      steps.push({
        id: `s${steps.length + 1}`,
        from,
        to,
        label: label || `${actors.get(from)!.label} → ${actors.get(to)!.label}`.slice(0, schema.MAX_LABEL_CHARS),
        narration: label || `${actors.get(from)!.label} passes to ${actors.get(to)!.label}.`,
        kind: m[2]!.includes(".") ? "async" : "request",
      });
      rest = m[4]!;
      m = next;
    }
  }
  if (steps.length === 0) throw new MermaidError("No edges found (expected lines like `A --> B`).");
  void header;
  return { id: "mermaid", title, layout: "flow", actors: [...actors.values()], steps };
}
