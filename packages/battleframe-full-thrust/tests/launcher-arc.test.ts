import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSalvoAtTarget, type SalvoContext } from "../src/combat/salvo";
import { fireNeedleAtSystem, type NeedleContext } from "../src/combat/needle";
import { withRules } from "./helpers/world";

let restoreRules: () => void;
beforeEach(() => { restoreRules = withRules(); });
afterEach(() => { restoreRules(); });

function target() {
  const system: Record<string, any> = {
    screens: 0, pds: 0, pdsLost: 0, fcs: 1, fcsLost: 0, thrust: 0,
    armour: { boxes: 0, damage: 0 }, hull: { boxes: 18, damage: 0, rows: 3 }, weapons: []
  };
  return {
    token: {}, system,
    update: async (data: Record<string, any>) => Object.assign(system, data),
    toggleStatusEffect: async () => undefined
  };
}

function context(dice: { rollPool: (count: number, size: number, options?: unknown) => Promise<number[]> }) {
  return {
    measure: { between: () => ({ distance: 1 }) },
    facing: { bearingOf: () => 0 }, dice
  };
}

describe("launcher arc selection", () => {
  it("fires the first bearing salvo launcher and spends that launcher", async () => {
    const weapons = [
      { kind: "salvo", arcs: ["A"] as any },
      { kind: "salvo", arcs: ["F"] as any }
    ];
    let updated: any;
    const report = await resolveSalvoAtTarget({
      attacker: { token: {}, system: { weapons }, update: async (data) => { updated = data["system.weapons"]; } },
      target: target() as any,
      context: context({ rollPool: async (count) => count ? [1] : [] }) as SalvoContext
    });
    expect(report.fired).toBe(true);
    expect(report.spentIndex).toBe(1);
    expect(updated[0].spent).toBeUndefined();
    expect(updated[1].spent).toBe(true);
  });

  it("fires the first bearing needle launcher", async () => {
    const weapons = [
      { kind: "needle", arcs: ["A"] as any },
      { kind: "needle", arcs: ["F"] as any }
    ];
    const report = await fireNeedleAtSystem({
      attacker: { token: {}, system: { weapons } }, target: target() as any,
      systemType: "fcs",
      context: context({ rollPool: async (count) => count ? [1] : [] }) as NeedleContext
    });
    expect(report.fired).toBe(true);
  });

  it("returns out-of-arc when no usable launcher bears", async () => {
    const salvo = await resolveSalvoAtTarget({
      attacker: { token: {}, system: { weapons: [
        { kind: "salvo", arcs: ["A"] as any }, { kind: "salvo", arcs: ["AS"] as any }
      ] } }, target: target() as any,
      context: context({ rollPool: async () => [] }) as SalvoContext
    });
    const needle = await fireNeedleAtSystem({
      attacker: { token: {}, system: { weapons: [
        { kind: "needle", arcs: ["A"] as any }, { kind: "needle", arcs: ["AS"] as any }
      ] } }, target: target() as any, systemType: "fcs",
      context: context({ rollPool: async () => [] }) as NeedleContext
    });
    expect(salvo.reason).toBe("out-of-arc");
    expect(needle.reason).toBe("out-of-arc");
  });

  it("keeps a sole bearing launcher usable", async () => {
    const salvo = await resolveSalvoAtTarget({
      attacker: { token: {}, system: { weapons: [{ kind: "salvo", arcs: ["F"] as any }] } },
      target: target() as any,
      context: context({ rollPool: async (count) => count ? [1] : [] }) as SalvoContext
    });
    const needle = await fireNeedleAtSystem({
      attacker: { token: {}, system: { weapons: [{ kind: "needle", arcs: ["F"] as any }] } },
      target: target() as any, systemType: "fcs",
      context: context({ rollPool: async (count) => count ? [1] : [] }) as NeedleContext
    });
    expect(salvo.fired).toBe(true);
    expect(needle.fired).toBe(true);
  });
});
