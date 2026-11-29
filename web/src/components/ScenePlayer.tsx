/**
 * The scene player: a diagram where each step is a packet that travels from
 * one actor to the next, with narration underneath, alternative paths, and a
 * Predict mode that asks where the packet goes before showing it.
 */
import * as React from "react";
import * as icons from "../../../src/shared/icons";
import * as geometry from "../../../src/shared/layout";
import * as look from "../../../src/shared/look";
import * as sceneLib from "../../../src/shared/scene";
import type * as schema from "../../../src/shared/schema";
import * as gif from "../lib/gif";
import * as api from "../lib/api";
import { Icon } from "./Icon";
import { Cite, Markdown } from "./Markdown";

/** Playback speeds the speed button cycles through. */
const SPEEDS = [1, 1.5, 2, 0.75];
/** How long a Predict verdict shows before the packet moves. */
const VERDICT_MS = 650;
/** Tallest the stage gets before it scrolls, so long sequences fit a screen. */
const MAX_STAGE_PX = 560;
const MAX_STAGE_PX_COMPACT = 360;
/** Re-center the stage once the current row passes this fraction of its height, so the next rows stay visible. */
const SCROLL_AT_FRACTION = 0.6;
/** Smallest stage before it scrolls, so a short window still shows a few rows. */
const MIN_STAGE_PX = 240;
/** Page height used around the stage (header, title, lead, actor row, narration, controls), so the narration stays on screen. */
const STAGE_VIEWPORT_RESERVE_PX = 520;

type Phase = "idle" | "travel" | "dwell" | "await";

export interface ShareAction {
  label: string;
  icon: string;
  run: () => void | Promise<void>;
}

export interface ScenePlayerProps {
  scene: schema.Scene;
  /** Start playing as soon as it appears. */
  autoPlay?: boolean;
  /** Answer the keyboard anywhere on the page, not only when focused. */
  globalKeys?: boolean;
  /** Smaller, for answers in the margin. */
  compact?: boolean;
  /** Hide the title row (when the page already shows it). */
  hideTitle?: boolean;
  onAskStep?: (step: schema.Step) => void;
  /** Change or fix this step (with AI or by hand). */
  onChangeStep?: (step: schema.Step) => void;
  onOpenCode?: (ref: { file: string; startLine: number; endLine: number }) => void;
  share?: ShareAction[];
  /** Called with a short line to show the reader (e.g. "GIF saved"). */
  onToast?: (text: string) => void;
}

function useMarkerId(): string {
  return `m${React.useId().replace(/[^a-zA-Z0-9]/g, "")}`;
}

export function ScenePlayer(props: ScenePlayerProps) {
  const { scene } = props;
  const [pathId, setPathId] = React.useState(sceneLib.MAIN_PATH);
  const steps = React.useMemo(() => sceneLib.pathSteps(scene, pathId), [scene, pathId]);
  const geo = React.useMemo(() => geometry.layout(scene, steps), [scene, steps]);
  const [cur, setCur] = React.useState(-1);
  const [phase, setPhase] = React.useState<Phase>("idle");
  const [t, setT] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  const [speed, setSpeed] = React.useState(1);
  const [predict, setPredict] = React.useState(false);
  const [verdict, setVerdict] = React.useState<{ guess: string; right: boolean } | null>(null);
  const [score, setScore] = React.useState({ right: 0, total: 0 });
  const [menu, setMenu] = React.useState(false);
  const [busy, setBusy] = React.useState("");
  const rootRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const mid = useMarkerId();

  // A new scene (an edit, a retry) starts over.
  React.useEffect(() => {
    setPathId(sceneLib.MAIN_PATH);
    setCur(-1);
    setPhase("idle");
    setPlaying(false);
    setScore({ right: 0, total: 0 });
    setVerdict(null);
  }, [scene]);

  const go = React.useCallback((i: number, animate = true) => {
    setCur(i);
    setT(animate ? 0 : 1);
    setPhase(animate ? "travel" : "dwell");
  }, []);

  const branchStepIds = React.useMemo(() => {
    const b = scene.branches?.find((x) => x.id === pathId);
    return new Set(b?.steps.map((s) => s.id) ?? []);
  }, [scene, pathId]);

  const atEnd = cur >= steps.length - 1 && phase !== "travel" && phase !== "await";
  const done = steps.length > 0 && atEnd && cur === steps.length - 1;

  const advance = React.useCallback(() => {
    if (cur + 1 >= steps.length) {
      setPlaying(false);
      setPhase("idle");
      return;
    }
    if (predict) {
      setVerdict(null);
      setPhase("await");
      return;
    }
    go(cur + 1);
  }, [cur, steps.length, predict, go]);

  // The packet's trip.
  React.useEffect(() => {
    if (phase !== "travel") return;
    let raf = 0;
    const start = performance.now();
    const total = look.TRAVEL_MS / speed;
    const tick = (now: number) => {
      const x = Math.min(1, (now - start) / total);
      setT(x);
      if (x < 1) raf = requestAnimationFrame(tick);
      else setPhase("dwell");
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, cur, speed]);

  // The pause to read, then on to the next step.
  React.useEffect(() => {
    if (phase !== "dwell" || !playing) return;
    const step = steps[cur];
    if (!step) return;
    const timer = setTimeout(advance, look.dwellMs(step) / speed);
    return () => clearTimeout(timer);
  }, [phase, playing, cur, steps, speed, advance]);

  React.useEffect(() => {
    if (props.autoPlay && steps.length) {
      const timer = setTimeout(() => {
        setPlaying(true);
        if (predict) setPhase("await");
        else go(0);
      }, 500);
      return () => clearTimeout(timer);
    }
    // Only on first show of a scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  // Keep the current row in view on long sequences.
  React.useEffect(() => {
    const el = scrollRef.current;
    const s = geo.steps[cur];
    if (!el || !s || geo.layout !== "sequence") return;
    const scale = el.clientWidth / geo.width;
    const y = (s.at(0).y - geometry.SEQ_HEADER_H) * scale;
    if (y < el.scrollTop + 40 || y > el.scrollTop + el.clientHeight * SCROLL_AT_FRACTION) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 2), behavior: "smooth" });
  }, [cur, geo]);

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    setPlaying(true);
    if (cur === -1 || done) {
      setScore({ right: 0, total: 0 });
      if (predict) {
        setCur(-1);
        setVerdict(null);
        setPhase("await");
      } else go(0);
    } else if (phase === "idle") advance();
  };
  const next = () => {
    if (phase === "travel") {
      setT(1);
      setPhase("dwell");
      return;
    }
    if (phase === "await") return;
    advance();
  };
  const prev = () => {
    setPlaying(false);
    setVerdict(null);
    if (cur > 0) go(cur - 1, false);
    else {
      setCur(-1);
      setPhase("idle");
    }
  };
  const jump = (i: number) => {
    setVerdict(null);
    go(i);
  };
  const pickPath = (id: string) => {
    setPathId(id);
    setVerdict(null);
    const b = scene.branches?.find((x) => x.id === id);
    const fork = b ? scene.steps.findIndex((s) => s.id === b.forkAfter) : -1;
    // A branch starts right where it splits off, so the difference is what plays.
    setPlaying(true);
    if (b && fork >= 0) go(fork + 1);
    else go(0);
  };
  const guess = (actorId: string) => {
    const nextStep = steps[cur + 1];
    if (phase !== "await" || !nextStep) return;
    const right = actorId === nextStep.to;
    setVerdict({ guess: actorId, right });
    setScore((s) => ({ right: s.right + (right ? 1 : 0), total: s.total + 1 }));
    setPhase("idle");
    setTimeout(() => go(cur + 1), VERDICT_MS);
  };

  const onKey = (e: KeyboardEvent | React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable]")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === " " || e.key === "k") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowRight" || e.key === "l") {
      e.preventDefault();
      next();
    } else if (e.key === "ArrowLeft" || e.key === "j") {
      e.preventDefault();
      prev();
    } else if (e.key === "p") {
      setPredict((x) => !x);
    }
  };
  const keyRef = React.useRef(onKey);
  keyRef.current = onKey;
  React.useEffect(() => {
    if (!props.globalKeys) return;
    const h = (e: KeyboardEvent) => {
      if (rootRef.current?.contains(e.target as Node) && e.target !== document.body) return;
      if ((e.target as HTMLElement).closest("button") && e.key === " ") return;
      keyRef.current(e);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [props.globalKeys]);

  const saveGif = async () => {
    setMenu(false);
    setBusy("Making GIF…");
    try {
      const blob = await gif.sceneGif(scene, pathId, (p) => setBusy(`Making GIF… ${Math.round(p * 100)}%`));
      api.saveBlob(blob, `${gif.fileSlug(scene.title)}.gif`);
      props.onToast?.("GIF saved to Downloads.");
    } catch (e) {
      props.onToast?.(`Could not make the GIF: ${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  const step = steps[cur];
  const nextStep = steps[cur + 1];
  const state = geometry.stateAfter(steps, phase === "travel" ? cur : cur + 1);
  const actor = (id: string) => scene.actors.find((a) => a.id === id);
  const showGhosts = !predict;
  const awaiting = phase === "await";
  const kindColor = step ? look.KIND_VAR[step.kind] : "var(--accent)";
  const p = look.ease(t);

  const actorActive = (id: string) => (step && (phase === "travel" || phase === "dwell") && (step.from === id || step.to === id) ? kindColor : null);
  const actorHit = (id: string) => step && phase === "dwell" && step.to === id;
  const awaitingFrom = awaiting ? nextStep?.from : undefined;

  const drawActor = (a: schema.Actor) => {
    const box = geo.actors.get(a.id);
    if (!box) return null;
    const active = actorActive(a.id);
    const hit = actorHit(a.id);
    const isFlow = geo.layout === "flow";
    const st = state.get(a.id);
    const pickable = awaiting;
    const verdictHere = verdict && (verdict.guess === a.id ? (verdict.right ? "var(--green)" : "var(--red)") : !verdict.right && nextStep?.to === a.id ? "var(--green)" : null);
    const stroke = verdictHere ?? (awaitingFrom === a.id ? "var(--accent)" : active ?? "var(--line)");
    const iconSize = 20;
    return (
      <g
        key={a.id}
        className={`actor${pickable ? " pickable" : ""}`}
        transform={`translate(${box.x},${box.y})`}
        onClick={pickable ? () => guess(a.id) : undefined}
        role={pickable ? "button" : undefined}
        aria-label={pickable ? `Guess ${a.label}` : undefined}
      >
        <title>{a.note ? `${a.label}: ${a.note}` : a.label}</title>
        {hit && <rect className="hit-ring" width={box.w} height={box.h} rx={12} fill="none" stroke={kindColor} strokeWidth={2} />}
        <rect className="box" width={box.w} height={box.h} rx={12} fill="var(--card)" stroke={stroke} strokeWidth={active || verdictHere || awaitingFrom === a.id ? 2 : 1} />
        {isFlow ? (
          <>
            <SvgIcon name={look.actorIcon(a.kind)} x={12} y={(box.h - iconSize) / 2} size={iconSize} color={active ?? "var(--soft)"} />
            <text x={40} y={box.h / 2 + 4.5} fontSize={13} fontWeight={600} fill="var(--text)">
              {geometry.fitText(a.label, box.w - 48, 13)}
            </text>
          </>
        ) : (
          <>
            <SvgIcon name={look.actorIcon(a.kind)} x={box.w / 2 - iconSize / 2} y={9} size={iconSize} color={active ?? "var(--soft)"} />
            <text x={box.w / 2} y={47} fontSize={12.5} fontWeight={600} fill="var(--text)" textAnchor="middle">
              {geometry.fitText(a.label, box.w - 12, 12.5)}
            </text>
          </>
        )}
        {st && <StateChip key={st} text={st} x={box.w / 2} y={box.h + 7} maxW={Math.max(box.w + 24, 110)} />}
      </g>
    );
  };

  const drawStep = (s: schema.Step, i: number) => {
    const g = geo.steps[i];
    if (!g) return null;
    const isCur = i === cur && phase !== "await";
    const past = i < cur || (i === cur && phase === "await");
    if (!isCur && !past && !showGhosts) return null;
    const color = isCur ? look.KIND_VAR[s.kind] : s.kind === "error" && past ? "var(--red)" : "var(--muted)";
    const opacity = isCur ? 0.35 + 0.65 * Math.min(1, t * 1.6) : past ? 0.55 : 0.13;
    const marker = isCur ? s.kind : s.kind === "error" && past ? "error" : "muted";
    const showLabel = geo.layout === "sequence" ? true : isCur;
    const fs = 12;
    return (
      <g key={s.id + i} className="arrow" opacity={opacity}>
        <path d={g.d} fill="none" stroke={color} strokeWidth={isCur ? 2.2 : 1.5} strokeDasharray={look.KIND_DASH[s.kind].join(" ") || undefined} markerEnd={`url(#${mid}-${marker})`} />
        {showLabel && (
          <text x={g.label.x} y={g.label.y} fontSize={fs} fontWeight={isCur ? 600 : 500} fill={isCur ? "var(--text)" : "var(--soft)"} textAnchor={g.labelAnchor} stroke="var(--stage)" strokeWidth={4} paintOrder="stroke" strokeLinejoin="round">
            {geometry.fitText(s.label, g.labelWidth, fs)}
          </text>
        )}
      </g>
    );
  };

  const packet = step && phase === "travel" && geo.steps[cur] ? geo.steps[cur]!.at(p) : null;
  const markers = (
    <defs>
      {[...Object.keys(look.KIND_VAR), "muted"].map((k) => (
        <marker key={k} id={`${mid}-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,1 L9,5 L0,9 z" fill={k === "muted" ? "var(--muted)" : look.KIND_VAR[k as schema.StepKind]} />
        </marker>
      ))}
    </defs>
  );
  const packetEl = packet && step && (
    <g pointerEvents="none">
      <circle cx={packet.x} cy={packet.y} r={13} fill={look.KIND_VAR[step.kind]} opacity={0.16} />
      <circle cx={packet.x} cy={packet.y} r={6} fill={look.KIND_VAR[step.kind]} stroke="var(--stage)" strokeWidth={2} />
    </g>
  );

  const HEADER_H = geometry.SEQ_HEADER_H;
  let stage: React.ReactNode;
  if (geo.layout === "sequence") {
    const rowBand = step && geo.steps[cur] && phase !== "await" ? geo.steps[cur]!.at(0).y : null;
    stage = (
      <div className="stage-scroll" ref={scrollRef} style={{ maxHeight: props.compact ? MAX_STAGE_PX_COMPACT : `min(${MAX_STAGE_PX}px, max(${MIN_STAGE_PX}px, calc(100vh - ${STAGE_VIEWPORT_RESERVE_PX}px)))` }}>
        <svg className="scene head" viewBox={`0 0 ${geo.width} ${HEADER_H}`} role="img" aria-label={scene.title}>
          {scene.actors.map(drawActor)}
        </svg>
        <svg className="scene" viewBox={`0 ${HEADER_H} ${geo.width} ${geo.height - HEADER_H}`}>
          {markers}
          {geo.lifelines?.map((l) => (
            <line key={l.id} x1={l.x} x2={l.x} y1={HEADER_H} y2={l.y2} stroke="var(--line)" strokeWidth={1.5} strokeDasharray="3 5" />
          ))}
          {rowBand !== null && <rect x={0} y={rowBand - 26} width={geo.width} height={46} fill="var(--accent-soft)" opacity={0.55} />}
          {steps.map((s, i) =>
            i <= cur || showGhosts ? (
              <text key={`n${i}`} x={10} y={(geo.steps[i]?.at(0).y ?? 0) + 4} fontSize={10.5} fill="var(--muted)" fontWeight={i === cur ? 700 : 400}>
                {i + 1}
              </text>
            ) : null,
          )}
          {steps.map(drawStep)}
          {packetEl}
        </svg>
      </div>
    );
  } else {
    stage = (
      <svg className="scene" viewBox={`0 0 ${geo.width} ${geo.height}`} role="img" aria-label={scene.title}>
        {markers}
        {steps.map(drawStep)}
        {scene.actors.map(drawActor)}
        {packetEl}
      </svg>
    );
  }

  const from = step ? actor(step.from) : undefined;
  const to = step ? actor(step.to) : undefined;
  const branch = scene.branches?.find((b) => b.id === pathId);

  return (
    <div
      className={`player${props.compact ? " compact" : ""}`}
      ref={rootRef}
      tabIndex={0}
      onKeyDown={(e) => onKey(e)}
      aria-label={`Diagram: ${scene.title}. Space plays, arrows step.`}
    >
      {!props.hideTitle && (
        <div className="player-head">
          <Icon name="workflow" className="muted" />
          <span className="title">{scene.title}</span>
          {scene.caption && <span className="caption">{scene.caption}</span>}
        </div>
      )}
      {(scene.branches?.length ?? 0) > 0 && (
        <div className="paths" role="tablist" aria-label="Paths">
          {sceneLib.pathIds(scene).map((id) => {
            const b = scene.branches?.find((x) => x.id === id);
            return (
              <button key={id} role="tab" aria-selected={id === pathId} className={id === pathId ? "on" : ""} onClick={() => pickPath(id)} title={b?.description}>
                {b ? (
                  <>
                    <Icon name="merge" size={12} className="fork" />
                    {b.label}
                  </>
                ) : (
                  "Main path"
                )}
              </button>
            );
          })}
        </div>
      )}
      <div className={`stage ${geo.layout}`}>{stage}</div>
      <div className="controls">
        <button className="icon" onClick={prev} disabled={cur < 0} aria-label="Previous step" title="Previous (←)">
          <Icon name="prev" />
        </button>
        <button className="play" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause (Space)" : "Play (Space)"}>
          <Icon name={playing ? "pause" : done ? "refresh" : "play"} />
        </button>
        <button className="icon" onClick={next} disabled={awaiting || (cur >= steps.length - 1 && phase !== "travel")} aria-label="Next step" title="Next (→)">
          <Icon name="next" />
        </button>
        <div className="dots">
          {steps.map((s, i) => (
            <button
              key={s.id + i}
              className={`${i < cur ? "past" : i === cur ? "now" : ""}${s.kind === "error" ? " err" : ""}`}
              onClick={() => jump(i)}
              aria-label={`Step ${i + 1}: ${s.label}`}
              title={`${i + 1}. ${s.label}`}
            />
          ))}
        </div>
        <button className="text speed" onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!)} title="Speed">
          {speed}×
        </button>
        <button
          className={`text${predict ? " on-text" : ""}`}
          onClick={() => {
            setPredict((x) => !x);
            setVerdict(null);
            if (phase === "await") setPhase("idle");
          }}
          aria-pressed={predict}
          title="Predict: guess where each message goes before it does (P)"
          style={predict ? { color: "var(--accent)", background: "var(--accent-soft)" } : undefined}
        >
          <Icon name="target" />
          Predict
        </button>
        <div className="menu-wrap">
          <button className="text" onClick={() => setMenu((x) => !x)} aria-expanded={menu} disabled={!!busy}>
            {busy ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="share" />}
            {busy || "Share"}
          </button>
          {menu && (
            <>
              <div style={{ position: "fixed", inset: 0, zIndex: 29 }} onClick={() => setMenu(false)} />
              <div className="menu up">
                <button onClick={saveGif}>
                  <Icon name="gif" />
                  Download GIF<span className="hint">{steps.length} steps</span>
                </button>
                {props.share?.map((a) => (
                  <button
                    key={a.label}
                    onClick={() => {
                      setMenu(false);
                      void a.run();
                    }}
                  >
                    <Icon name={a.icon} />
                    {a.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="narration" aria-live="polite">
        {cur === -1 && !awaiting ? (
          <>
            <div className="meta">
              <span className="count">{steps.length} steps</span>
              <span>·</span>
              <span>{scene.actors.length} parts</span>
              {(scene.branches?.length ?? 0) > 0 && (
                <>
                  <span>·</span>
                  <span>{scene.branches!.length + 1} paths</span>
                </>
              )}
            </div>
            <div className="text">
              <p className="muted">
                Press <kbd>Space</kbd> to play, <kbd>→</kbd> to step. Turn on <b>Predict</b> to guess where each message goes before you see it.
              </p>
            </div>
          </>
        ) : awaiting && nextStep ? (
          <div className="predict-bar">
            <Icon name="target" />
            {cur === -1 ? "It starts at" : "Now"} <b>{actor(nextStep.from)?.label}</b>. Where does it go next? Click a part.
          </div>
        ) : step ? (
          <>
            <div className="meta">
              <span className="count">
                {cur + 1} / {steps.length}
              </span>
              <span className="chip" style={{ color: look.KIND_VAR[step.kind] }}>
                {look.KIND_LABEL[step.kind]}
              </span>
              {branchStepIds.has(step.id) && branch && (
                <span className="chip accent">
                  <Icon name="merge" size={11} />
                  {branch.label}
                </span>
              )}
              {step.inferred && (
                <span className="chip amber" title="Nothing in the sources backs this step directly; it is the model's best understanding.">
                  inferred
                </span>
              )}
            </div>
            <div className="row" style={{ gap: 2 }}>
              {props.onAskStep && (
                <button className="text" onClick={() => props.onAskStep!(step)} title="Ask a question about this step">
                  <Icon name="message" />
                  Ask
                </button>
              )}
              {props.onChangeStep && (
                <button className="text" onClick={() => props.onChangeStep!(step)} title="Change or fix this step">
                  <Icon name="wand" />
                  Change
                </button>
              )}
            </div>
            {verdict && (
              <div className={`predict-bar ${verdict.right ? "right" : "wrong"}`}>
                <Icon name={verdict.right ? "check" : "x"} />
                {verdict.right ? "Right." : `Not quite: it goes to ${to?.label}.`}
                <span className="spacer" />
                <span className="small">
                  {score.right} / {score.total} right
                </span>
              </div>
            )}
            <div className="step-label" style={{ gridColumn: "1 / -1" }}>
              {from?.label}
              {step.from !== step.to && (
                <>
                  {" "}
                  <span className="muted">→</span> {to?.label}
                </>
              )}
              <span className="muted">: </span>
              {step.label}
            </div>
            {step.narration.trim() !== step.label.trim() && (
              <div className="text" key={step.id}>
                <Markdown md={step.narration} />
              </div>
            )}
            {step.payload && <div className="payload">{step.payload}</div>}
            {(step.refs?.length ?? 0) > 0 && (
              <div className="refs">
                {step.refs!.map((r, k) =>
                  r.type === "code" ? (
                    <button key={k} onClick={() => props.onOpenCode?.(r)} disabled={!props.onOpenCode} title="Open the code">
                      <Icon name="code" size={13} />
                      {r.file}:{r.startLine}
                      {r.endLine !== r.startLine ? `–${r.endLine}` : ""}
                    </button>
                  ) : (
                    <Cite key={k} id={r.sourceId} />
                  ),
                )}
              </div>
            )}
            {done && (
              <div className="done">
                <Icon name="check" className="muted" />
                {predict && score.total > 0 ? (
                  <span>
                    You called <b>{score.right}</b> of {score.total} hops.
                  </span>
                ) : (
                  <span>That is the whole path.</span>
                )}
                {scene.branches
                  ?.filter((b) => b.id !== pathId)
                  .map((b) => (
                    <button key={b.id} className="secondary" onClick={() => pickPath(b.id)} title={b.description}>
                      <Icon name="merge" size={14} />
                      What if: {b.label}
                    </button>
                  ))}
                {pathId !== sceneLib.MAIN_PATH && (
                  <button className="text" onClick={() => pickPath(sceneLib.MAIN_PATH)}>
                    Back to the main path
                  </button>
                )}
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** A Lucide icon placed inside an SVG drawing. */
export function SvgIcon({ name, x, y, size, color }: { name: string; x: number; y: number; size: number; color: string }) {
  const node = icons.ICONS[name];
  if (!node) return null;
  return (
    <svg x={x} y={y} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ transition: "stroke 0.2s" }}>
      {node.map(([tag, attrs], i) => React.createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

function StateChip({ text, x, y, maxW }: { text: string; x: number; y: number; maxW: number }) {
  const fs = 11;
  const label = geometry.fitText(text, maxW - 16, fs);
  const w = Math.min(maxW, geometry.approxTextWidth(label, fs) + 18);
  return (
    <g className="state-chip">
      <title>{text}</title>
      <rect x={x - w / 2} y={y} width={w} height={20} rx={10} fill="var(--amber-soft)" />
      <text x={x} y={y + 14} fontSize={fs} fill="var(--amber)" textAnchor="middle" fontWeight={500}>
        {label}
      </text>
    </g>
  );
}
