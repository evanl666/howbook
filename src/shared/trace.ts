/**
 * Real traces to scenes: a browser HAR file or an OpenTelemetry / Jaeger trace
 * becomes a playable replay of what actually happened, with real timings.
 */
import * as mermaid from "./mermaid";
import * as schema from "./schema";

export class TraceError extends Error {}

/** Hosts or services drawn as their own actor; the rest are folded into "Other". */
export const MAX_TRACE_ACTORS = 8;
/** Requests kept from a HAR; the rest (usually assets) are summarized. */
export const MAX_HAR_REQUESTS = 12;
/** Cross-service calls kept from a trace (each gives a call and a reply step). */
export const MAX_TRACE_CALLS = 13;

/**
 * Detects the trace format and converts it.
 *
 * @param raw - Parsed JSON of a HAR, an OTLP JSON export, or a Jaeger JSON export.
 * @throws TraceError when the format is unknown or the trace is empty.
 */
export function traceToScene(raw: unknown): { scene: schema.Scene; origin: "har" | "otel" } {
  const r = raw as Record<string, unknown>;
  if (r && typeof r === "object" && "log" in r) return { scene: harToScene(raw), origin: "har" };
  if (r && typeof r === "object" && ("resourceSpans" in r || "data" in r || "spans" in r)) {
    return { scene: spansToScene(collectSpans(raw)), origin: "otel" };
  }
  throw new TraceError("Not a HAR, OpenTelemetry (OTLP JSON) or Jaeger trace.");
}

interface HarEntry {
  startedDateTime?: string;
  time?: number;
  request?: { method?: string; url?: string; postData?: { mimeType?: string; text?: string } };
  response?: { status?: number; statusText?: string; content?: { mimeType?: string; size?: number } };
  _resourceType?: string;
}

const ASSET = /\.(png|jpe?g|gif|svg|webp|ico|woff2?|ttf|css|map)(\?|$)/i;

function ms(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "";
  return n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(2)} s`;
}

/** A browser HAR: the page and its API calls as request/response pairs between the browser and each host. */
export function harToScene(raw: unknown): schema.Scene {
  const entries = ((raw as { log?: { entries?: HarEntry[] } }).log?.entries ?? []).filter((e) => e.request?.url);
  if (entries.length === 0) throw new TraceError("The HAR file has no requests.");
  entries.sort((a, b) => String(a.startedDateTime).localeCompare(String(b.startedDateTime)));
  const important = entries.filter((e) => !ASSET.test(e.request!.url!) && !/^(image|font|stylesheet|media)$/.test(e._resourceType ?? ""));
  const picked = (important.length ? important : entries).slice(0, MAX_HAR_REQUESTS);
  const skipped = entries.length - picked.length;

  const hostCount = new Map<string, number>();
  for (const e of picked) {
    const host = new URL(e.request!.url!).host;
    hostCount.set(host, (hostCount.get(host) ?? 0) + 1);
  }
  const topHosts = [...hostCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_TRACE_ACTORS - 1).map(([h]) => h);
  const hostId = (host: string) => (topHosts.includes(host) ? `h${topHosts.indexOf(host)}` : "other");
  const actors: schema.Actor[] = [{ id: "browser", label: "Browser", kind: "browser" }];
  topHosts.forEach((h, i) => actors.push({ id: `h${i}`, label: h, kind: mermaid.guessKind(h) === "service" ? "server" : mermaid.guessKind(h) }));
  if (picked.some((e) => !topHosts.includes(new URL(e.request!.url!).host))) actors.push({ id: "other", label: "Other hosts", kind: "external" });

  const steps: schema.Step[] = [];
  picked.forEach((e, i) => {
    const url = new URL(e.request!.url!);
    const method = e.request!.method ?? "GET";
    const to = hostId(url.host);
    const status = e.response?.status ?? 0;
    const path = `${url.pathname}${url.search}`;
    steps.push({
      id: `r${i + 1}`,
      from: "browser",
      to,
      label: `${method} ${path}`.slice(0, schema.MAX_LABEL_CHARS),
      payload: e.request!.postData?.text ? e.request!.postData.text.slice(0, schema.MAX_PAYLOAD_CHARS) : `${method} ${url.host}${path}`.slice(0, schema.MAX_PAYLOAD_CHARS),
      narration: `The browser sends ${method} ${path} to ${url.host}${e.startedDateTime ? ` at ${e.startedDateTime.slice(11, 23)}` : ""}.`,
      kind: "request",
    });
    const mime = e.response?.content?.mimeType?.split(";")[0] ?? "";
    steps.push({
      id: `a${i + 1}`,
      from: to,
      to: "browser",
      label: `${status} ${e.response?.statusText ?? ""}`.trim().slice(0, schema.MAX_LABEL_CHARS) || "no response",
      payload: [mime, e.response?.content?.size ? `${e.response.content.size} bytes` : "", ms(e.time)].filter(Boolean).join(" · ") || undefined,
      narration: status === 0 ? "No response came back (blocked, cancelled or failed)." : `${url.host} answers ${status}${mime ? ` with ${mime}` : ""}${e.time ? ` after ${ms(e.time)} in total` : ""}.`,
      kind: status === 0 || status >= 400 ? "error" : "response",
    });
  });
  const first = new URL(picked[0]!.request!.url!);
  return {
    id: "har",
    title: `Loading ${first.host}${first.pathname === "/" ? "" : first.pathname}`.slice(0, 80),
    caption: `${picked.length} of ${entries.length} requests replayed${skipped ? ` (${skipped} images, fonts and styles left out)` : ""}.`,
    layout: "sequence",
    actors,
    steps,
  };
}

export interface Span {
  id: string;
  parentId?: string;
  service: string;
  name: string;
  start: number;
  end: number;
  error: boolean;
  attrs: Record<string, string>;
}

function attrValue(v: unknown): string {
  if (!v || typeof v !== "object") return String(v ?? "");
  const o = v as Record<string, unknown>;
  for (const k of ["stringValue", "intValue", "doubleValue", "boolValue"]) if (k in o) return String(o[k]);
  return JSON.stringify(o);
}

/** Flattens OTLP JSON (resourceSpans) or Jaeger JSON (data[].spans) into spans in milliseconds. */
export function collectSpans(raw: unknown): Span[] {
  const out: Span[] = [];
  const r = raw as Record<string, unknown>;
  if (Array.isArray(r.resourceSpans)) {
    for (const rs of r.resourceSpans as Record<string, unknown>[]) {
      const resAttrs = ((rs.resource as { attributes?: { key: string; value: unknown }[] })?.attributes ?? []);
      const service = attrValue(resAttrs.find((a) => a.key === "service.name")?.value) || "service";
      for (const ss of (rs.scopeSpans ?? rs.instrumentationLibrarySpans ?? []) as { spans?: Record<string, unknown>[] }[]) {
        for (const s of ss.spans ?? []) {
          const attrs: Record<string, string> = {};
          for (const a of (s.attributes as { key: string; value: unknown }[]) ?? []) attrs[a.key] = attrValue(a.value);
          out.push({
            id: String(s.spanId),
            parentId: s.parentSpanId ? String(s.parentSpanId) : undefined,
            service,
            name: String(s.name ?? "span"),
            start: Number(s.startTimeUnixNano ?? 0) / 1e6,
            end: Number(s.endTimeUnixNano ?? 0) / 1e6,
            error: (s.status as { code?: unknown } | undefined)?.code === 2 || (s.status as { code?: unknown } | undefined)?.code === "STATUS_CODE_ERROR",
            attrs,
          });
        }
      }
    }
    return out;
  }
  const traces = Array.isArray(r.data) ? (r.data as Record<string, unknown>[]) : [r];
  for (const t of traces) {
    const processes = (t.processes ?? {}) as Record<string, { serviceName?: string }>;
    for (const s of (t.spans ?? []) as Record<string, unknown>[]) {
      const tags: Record<string, string> = {};
      for (const tag of (s.tags as { key: string; value: unknown }[]) ?? []) tags[tag.key] = String(tag.value);
      const parent = ((s.references as { refType?: string; spanID?: string }[]) ?? []).find((x) => x.refType === "CHILD_OF")?.spanID;
      out.push({
        id: String(s.spanID),
        parentId: parent,
        service: processes[String(s.processID)]?.serviceName ?? "service",
        name: String(s.operationName ?? "span"),
        start: Number(s.startTime ?? 0) / 1000,
        end: (Number(s.startTime ?? 0) + Number(s.duration ?? 0)) / 1000,
        error: tags.error === "true",
        attrs: tags,
      });
    }
  }
  return out;
}

function spanLabel(s: Span): string {
  const route = s.attrs["http.route"] ?? s.attrs["url.path"] ?? s.attrs["http.target"];
  const method = s.attrs["http.request.method"] ?? s.attrs["http.method"];
  if (method && route) return `${method} ${route}`;
  if (s.attrs["db.statement"] || s.attrs["db.query.text"]) return (s.attrs["db.operation"] ?? s.attrs["db.operation.name"] ?? "query").toUpperCase();
  return s.name;
}

/**
 * Turns spans into a sequence scene: one call and one reply for every span whose
 * parent ran in another service, in start order, timings in the narration.
 *
 * @throws TraceError when there are no spans or no calls between services.
 */
export function spansToScene(spans: Span[]): schema.Scene {
  if (spans.length === 0) throw new TraceError("The trace has no spans.");
  const byId = new Map(spans.map((s) => [s.id, s]));
  const t0 = Math.min(...spans.map((s) => s.start));
  const root = spans.find((s) => !s.parentId || !byId.has(s.parentId)) ?? spans[0]!;
  const calls = spans
    .filter((s) => s.parentId && byId.has(s.parentId) && byId.get(s.parentId)!.service !== s.service)
    .sort((a, b) => a.start - b.start)
    .slice(0, MAX_TRACE_CALLS);

  const order: string[] = [];
  const addService = (svc: string) => {
    if (!order.includes(svc)) order.push(svc);
  };
  addService("caller");
  addService(root.service);
  for (const c of calls) {
    addService(byId.get(c.parentId!)!.service);
    addService(c.service);
  }
  const kept = order.slice(0, MAX_TRACE_ACTORS + 1);
  const idOf = (svc: string) => (kept.includes(svc) ? `a${kept.indexOf(svc)}` : "other");
  const actors: schema.Actor[] = kept.map((svc, i) => ({
    id: `a${i}`,
    label: svc === "caller" ? "Caller" : svc,
    kind: svc === "caller" ? "client" : spans.some((s) => s.service === svc && (s.attrs["db.system"] || s.attrs["db.system.name"])) ? "database" : mermaid.guessKind(svc) === "service" ? "service" : mermaid.guessKind(svc),
  }));
  if (order.length > kept.length) actors.push({ id: "other", label: "Other services", kind: "service" });

  const at = (t: number) => `+${ms(t - t0) || "0 ms"}`;
  const steps: schema.Step[] = [
    {
      id: "in",
      from: idOf("caller"),
      to: idOf(root.service),
      label: spanLabel(root).slice(0, schema.MAX_LABEL_CHARS),
      payload: root.attrs["url.full"] ?? root.attrs["http.url"],
      narration: `The request enters ${root.service} as "${root.name}". The whole operation takes ${ms(root.end - root.start)}.`,
      kind: "request",
    },
  ];
  calls.forEach((c, i) => {
    const parent = byId.get(c.parentId!)!;
    const statement = c.attrs["db.statement"] ?? c.attrs["db.query.text"];
    steps.push({
      id: `c${i + 1}`,
      from: idOf(parent.service),
      to: idOf(c.service),
      label: spanLabel(c).slice(0, schema.MAX_LABEL_CHARS),
      payload: statement?.slice(0, schema.MAX_PAYLOAD_CHARS),
      narration: `At ${at(c.start)}, ${parent.service} calls ${c.service}: ${c.name}.`,
      kind: "request",
    });
    steps.push({
      id: `r${i + 1}`,
      from: idOf(c.service),
      to: idOf(parent.service),
      label: c.error ? "error" : `done in ${ms(c.end - c.start)}`,
      narration: c.error ? `${c.service} fails after ${ms(c.end - c.start)}${c.attrs["exception.message"] ? `: ${c.attrs["exception.message"]}` : ""}.` : `${c.service} answers after ${ms(c.end - c.start)}.`,
      kind: c.error ? "error" : "response",
    });
  });
  steps.push({
    id: "out",
    from: idOf(root.service),
    to: idOf("caller"),
    label: root.error ? "error" : `${root.attrs["http.response.status_code"] ?? root.attrs["http.status_code"] ?? "done"} in ${ms(root.end - root.start)}`,
    narration: `${root.service} finishes at ${at(root.end)}.`,
    kind: root.error ? "error" : "response",
  });
  return {
    id: "trace",
    title: `Trace: ${spanLabel(root)}`.slice(0, 80),
    caption: `${spans.length} spans across ${new Set(spans.map((s) => s.service)).size} services, ${ms(root.end - root.start)} end to end.`,
    layout: "sequence",
    actors,
    steps,
  };
}
