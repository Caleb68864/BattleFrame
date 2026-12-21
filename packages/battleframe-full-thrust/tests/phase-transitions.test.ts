import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advancePhaseCore, beginFirePhaseAction, newTurnAction } from "../src/ui/round-control";
import { withRules } from "./helpers/world";

let restoreRules: () => void;
beforeEach(() => {
  restoreRules = withRules();
});
afterEach(() => {
  restoreRules();
  vi.unstubAllGlobals();
});

/** Phase-transition coverage for ui/round-control.ts: plot -> fire -> new turn. Mocked Foundry only. */
function ship(id: string, disposition: number, order?: string) {
  const flags: Record<string, any> = {};
  if (order !== undefined) {
    flags.plottedOrder = order;
  }
  return {
    id,
    flags,
    actor: {
      type: "battleframe-full-thrust.ship",
      system: { velocity: 8, course: 3, thrust: 6 },
      isOwner: true,
      getFlag: (_m: string, k: string) => flags[k],
      setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
      unsetFlag: async (_m: string, k: string) => void delete flags[k],
      update: async () => undefined
    },
    document: { x: 0, y: 0, disposition, parent: { grid: { size: 50, distance: 1 } }, update: async () => undefined }
  };
}

function scene(flags: Record<string, any>) {
  return {
    grid: { size: 50, distance: 1 },
    getFlag: (_m: string, k: string) => flags[k],
    setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
    unsetFlag: async (_m: string, k: string) => void delete flags[k]
  };
}

const rounds = {
  createActivationOrder: (p: any) => ({
    serialize: () => ({ firstSideId: p.firstSideId, activatedIds: [], priorityPointer: 0, mainPointer: 0 }),
    isComplete: () => false,
    activeSideId: () => p.firstSideId,
    eligible: () => p.units.map((u: any) => u.id)
  }),
  restoreActivationOrder: vi.fn()
};

function world(opts: { isGM: boolean; ships: any[]; flags: Record<string, any>; rolls?: number[][] }) {
  const rolls = opts.rolls ?? [[5], [3]];
  const notifications = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  vi.stubGlobal("game", {
    ...(globalThis as any).game,
    user: { isGM: opts.isGM },
    battleframe: { dice: { rollPool: vi.fn(async () => rolls.shift() ?? [1]) }, rounds },
    combats: { active: undefined }
  });
  vi.stubGlobal("canvas", { tokens: { placeables: opts.ships }, scene: scene(opts.flags) });
  vi.stubGlobal("ChatMessage", { create: vi.fn(async () => undefined) });
  vi.stubGlobal("ui", { notifications });
  return notifications;
}

describe("beginFirePhaseAction", () => {
  it("refuses for a non-GM and opens nothing", async () => {
    const flags: Record<string, any> = {};
    const n = world({ isGM: false, ships: [ship("a", 1), ship("b", -1)], flags });
    await beginFirePhaseAction();
    expect(flags.firePhase).toBeUndefined();
    expect(n.warn).toHaveBeenCalled();
  });

  it("refuses with only one side on the table", async () => {
    const flags: Record<string, any> = {};
    const n = world({ isGM: true, ships: [ship("a", 1), ship("c", 1)], flags });
    await beginFirePhaseAction();
    expect(flags.firePhase).toBeUndefined();
    expect(n.warn).toHaveBeenCalled();
  });

  it("gives up after repeated tied initiative rolls without opening the phase", async () => {
    const flags: Record<string, any> = {};
    const n = world({ isGM: true, ships: [ship("a", 1), ship("b", -1)], flags, rolls: Array(40).fill([4]) });
    await beginFirePhaseAction();
    expect(flags.firePhase).toBeUndefined();
    expect(n.warn).toHaveBeenCalled();
  });

  it("opens the phase for the initiative winner", async () => {
    const flags: Record<string, any> = {};
    world({ isGM: true, ships: [ship("a", 1), ship("b", -1)], flags, rolls: [[2], [6]] });
    await beginFirePhaseAction();
    expect(flags.firePhase.firstSideId).toBe("-1");
  });
});

describe("advancePhaseCore transitions", () => {
  it("plot -> fire -> plot round trip leaves a clean slate", async () => {
    const flags: Record<string, any> = {};
    const a = ship("a", 1, "+4,P2");
    const b = ship("b", -1);
    world({ isGM: true, ships: [a, b], flags });
    const toFire = await advancePhaseCore();
    expect(flags.firePhase).toBeDefined();
    expect(a.flags.plottedOrder).toBeUndefined();
    expect(toFire.level).toBe("info");
    const toPlot = await advancePhaseCore();
    expect(flags.firePhase).toBeUndefined();
    expect(toPlot.message).not.toBe(toFire.message);
  });

  it("does not claim the fire phase began when it could not open (one side only)", async () => {
    const flags: Record<string, any> = {};
    world({ isGM: true, ships: [ship("a", 1, "+4,P2"), ship("c", 1)], flags });
    const outcome = await advancePhaseCore();
    expect(flags.firePhase).toBeUndefined();
    expect(outcome.level).toBe("warn");
  });
});

describe("newTurnAction", () => {
  it("refuses for a non-GM and leaves the fire phase and plots alone", async () => {
    const flags: Record<string, any> = { firePhase: { firstSideId: "1", activatedIds: [] } };
    const a = ship("a", 1, "+4,P2");
    world({ isGM: false, ships: [a], flags });
    await newTurnAction();
    expect(flags.firePhase).toBeDefined();
    expect(a.flags.plottedOrder).toBe("+4,P2");
  });
});
