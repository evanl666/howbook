import * as vitest from "vitest";
import * as layout from "../src/shared/layout";
import * as schema from "../src/shared/schema";

const { describe, expect, it } = vitest;

function step(id: string, from: string, to: string, extra: Partial<schema.Step> = {}): schema.Step {
  return { id, from, to, label: id, narration: id, kind: "request", ...extra };
}

const scene: schema.Scene = {
  id: "s",
  title: "t",
  layout: "sequence",
  actors: [
    { id: "a", label: "A", kind: "user" },
    { id: "b", label: "B", kind: "server" },
    { id: "c", label: "C", kind: "database" },
  ],
  steps: [step("1", "a", "b"), step("2", "b", "c"), step("3", "c", "c"), step("4", "c", "b", { kind: "response" })],
};

describe("sequence layout", () => {
  it("puts actors left to right and one row per step", () => {
    const g = layout.layout(scene, scene.steps);
    const xs = scene.actors.map((a) => g.actors.get(a.id)!.x);
    expect(xs).toEqual([...xs].sort((p, q) => p - q));
    expect(g.steps).toHaveLength(4);
    const ys = g.steps.map((s) => s.at(0).y);
    expect(ys[1]!).toBeGreaterThan(ys[0]!);
    expect(g.steps[2]!.self).toBe(true);
    expect(g.lifelines).toHaveLength(3);
  });

  it("moves the packet from sender to receiver", () => {
    const g = layout.layout(scene, scene.steps);
    const s = g.steps[0]!;
    expect(s.at(0).x).toBeLessThan(s.at(1).x);
    const back = g.steps[3]!;
    expect(back.at(0).x).toBeGreaterThan(back.at(1).x);
  });

  it("keeps self-step labels on the stage, looping left on the last actor", () => {
    const wide: schema.Scene = { ...scene, actors: [...scene.actors, { id: "d", label: "D", kind: "service" }, { id: "e", label: "E", kind: "model" }] };
    const g = layout.layout(wide, [step("1", "a", "a"), step("2", "e", "e")]);
    const [first, last] = g.steps;
    expect(first!.labelAnchor).toBe("start");
    expect(first!.label.x + first!.labelWidth).toBeLessThanOrEqual(g.width);
    expect(last!.labelAnchor).toBe("end");
    expect(last!.label.x - last!.labelWidth).toBeGreaterThanOrEqual(0);
    expect(last!.at(0.5).x).toBeLessThan(last!.at(0).x);
  });

  it("handles a path with no steps", () => {
    const g = layout.layout(scene, []);
    expect(g.steps).toEqual([]);
    expect(g.height).toBeGreaterThan(0);
  });
});

describe("flow layout", () => {
  const flow = { ...scene, layout: "flow" as const };

  it("ranks actors by who first reaches them", () => {
    const ranks = layout.flowRanks(flow, flow.steps);
    expect([ranks.get("a"), ranks.get("b"), ranks.get("c")]).toEqual([0, 1, 2]);
  });

  it("bows opposite edges apart and keeps the packet on the curve", () => {
    const g = layout.layout(flow, flow.steps);
    const there = g.steps[1]!.at(0.5);
    const back = g.steps[3]!.at(0.5);
    expect(Math.hypot(there.x - back.x, there.y - back.y)).toBeGreaterThan(20);
    expect(g.steps[2]!.self).toBe(true);
  });

  it("places a single-step scene", () => {
    const one = { ...flow, steps: [step("1", "a", "b")] };
    const g = layout.layout(one, one.steps);
    expect(g.steps).toHaveLength(1);
    expect(g.actors.size).toBe(3);
  });
});

describe("text helpers", () => {
  it("clips long text with an ellipsis and keeps short text", () => {
    expect(layout.fitText("short", 200, 12)).toBe("short");
    expect(layout.fitText("a very long label that will not fit", 60, 12).endsWith("…")).toBe(true);
    expect(layout.fitText("", 10, 12)).toBe("");
  });

  it("collects the latest state per actor", () => {
    const steps = [step("1", "a", "b", { state: [{ actor: "b", text: "one" }] }), step("2", "a", "b", { state: [{ actor: "b", text: "two" }] })];
    expect(layout.stateAfter(steps, 0).size).toBe(0);
    expect(layout.stateAfter(steps, 1).get("b")).toBe("one");
    expect(layout.stateAfter(steps, 2).get("b")).toBe("two");
  });
});
