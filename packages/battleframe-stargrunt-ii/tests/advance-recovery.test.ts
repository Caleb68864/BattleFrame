import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceTurnCore } from "../src/ui/round-control";
import { createStargruntRound, restoreStargruntRound, type StargruntUnit } from "../src/round/session";

afterEach(() => {
  delete (globalThis as any).game;
  delete (globalThis as any).canvas;
  delete (globalThis as any).ui;
});

function unitToken(id: string, disposition: number, update = vi.fn(async () => undefined)) {
  return {
    id,
    center: { x: 0, y: 0 },
    document: { id, disposition },
    actor: { id, type: "battleframe-stargrunt-ii.unit", name: id, update, toggleStatusEffect: vi.fn(async () => undefined), system: { figures: [], weapons: [] } }
  };
}

function world(state: unknown, tokens: any[]) {
  const setFlag = vi.fn(async () => undefined);
  const combat = { getFlag: (_s: string, k: string) => (k === "round" ? state : undefined), setFlag, startCombat: async () => undefined };
  (globalThis as any).game = { user: { isGM: true }, combat, battleframe: { dice: { roll: async () => ({ total: 5 }) } } };
  (globalThis as any).canvas = { tokens: { placeables: tokens } };
  return { setFlag };
}

const units: StargruntUnit[] = [
  { id: "f1", sideId: "friendly" },
  { id: "f2", sideId: "friendly" }
];

describe("a stale saved round (its first side has no units left)", () => {
  it("restores on the first remaining side instead of throwing", () => {
    const stale = { firstSideId: "hostile", activatedIds: [], turnPointer: 1, turn: 2, consecutivePasses: 0 };
    const round = restoreStargruntRound(units, stale);
    expect(round.activeSideId()).toBe("friendly");
    expect(round.serialize().turn).toBe(2); // the turn track survives
  });

  it("the turn control does not report an error for it", async () => {
    const stale = { firstSideId: "hostile", activatedIds: [], turnPointer: 0, turn: 1, consecutivePasses: 0 };
    world(stale, [unitToken("f1", 1), unitToken("f2", 1)]);
    const outcome = await advanceTurnCore();
    expect(outcome.level).not.toBe("error");
  });
});

describe("the next-turn reset", () => {
  it("still opens the next turn when one unit's update is rejected", async () => {
    const done = createStargruntRound(units, "friendly");
    done.activate("f1");
    done.activate("f2");
    const state = done.serialize();
    const bad = vi.fn(async () => {
      throw new Error("not permitted");
    });
    const w = world(state, [unitToken("f1", 1), unitToken("f2", 1, bad)]);
    const outcome = await advanceTurnCore();
    expect(outcome.level).toBe("info");
    const last = w.setFlag.mock.calls[w.setFlag.mock.calls.length - 1] as any[];
    expect(last[2].turn).toBe(2);
    expect(last[2].activatedIds).toEqual([]);
  });
});
