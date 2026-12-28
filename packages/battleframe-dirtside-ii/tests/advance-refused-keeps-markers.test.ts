import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceTurnCore, beginRoundState } from "../src/ui/round-control";

const MODULE = "battleframe-dirtside-ii";

afterEach(() => {
  delete (globalThis as any).game;
  delete (globalThis as any).canvas;
  delete (globalThis as any).ui;
});

function setup(activatedIds: string[]) {
  const roundUnits = [
    { id: "u1", playerId: "friendly" },
    { id: "u2", playerId: "hostile" }
  ];
  const state = { ...beginRoundState(roundUnits).state, activatedIds };
  const update = vi.fn(async () => undefined);
  const unitActor = { type: `${MODULE}.unit`, update };
  const token = (unitId: string, disposition: number) => ({
    actor: {
      type: `${MODULE}.vehicle`,
      getFlag: (_s: string, key: string) => (key === "unitId" ? unitId : undefined),
      flags: {}
    },
    document: { disposition }
  });
  const combat = {
    getFlag: (_s: string, key: string) => (key === "round" ? state : undefined),
    setFlag: vi.fn(async () => undefined),
    unsetFlag: vi.fn(async () => undefined)
  };
  (globalThis as any).canvas = { tokens: { placeables: [token("u1", 1), token("u2", -1)] } };
  (globalThis as any).game = {
    actors: { contents: [unitActor], get: () => undefined },
    combat,
    combats: { active: combat, contents: [combat] },
    user: { isGM: true }
  };
  return { update, combat };
}

describe("advanceTurnCore", () => {
  it("a refused advance (round in progress) updates no unit", async () => {
    const { update } = setup([]);
    const outcome = await advanceTurnCore();
    expect(outcome.level).toBe("warn");
    expect(update).not.toHaveBeenCalled();
  });

  it("a completed round still resets the unit markers", async () => {
    const { update } = setup(["u1", "u2"]);
    await advanceTurnCore();
    expect(update).toHaveBeenCalledWith({ "system.activated": false, "system.underFire": false });
  });
});

describe("advanceTurnCore with a stale saved round", () => {
  it("starts a fresh round when the saved first side has no units left", async () => {
    const { combat } = setup(["u1"]);
    const g = (globalThis as any).game;
    const stale = { ...beginRoundState([{ id: "x", playerId: "gone" }]).state };
    g.combat.getFlag = (_s: string, key: string) => (key === "round" ? stale : undefined);
    const outcome = await advanceTurnCore();
    expect(outcome.message).not.toContain("inProgress");
    expect(combat.setFlag).toHaveBeenCalled();
  });
});

describe("advanceTurnCore with no unit tokens on the scene", () => {
  it("clears no unit's markers (nothing can advance)", async () => {
    const { update } = setup(["u1", "u2"]);
    (globalThis as any).canvas = { tokens: { placeables: [] } };
    const outcome = await advanceTurnCore();
    expect(outcome.level).toBe("warn");
    expect(update).not.toHaveBeenCalled();
  });
});
