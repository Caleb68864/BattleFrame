import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoundsApi } from "../../battleframe/src/rounds/activation";
import { beginFirePhaseAction, fireAction, needleAction, salvoAction } from "../src/ui/round-control";
import { withRules } from "./helpers/world";

/** Fire, needle and salvo handlers, driven through the real engine fire order. Mocked Foundry only. */
let restoreRules: () => void;
beforeEach(() => {
  restoreRules = withRules();
});
afterEach(() => {
  restoreRules();
  vi.unstubAllGlobals();
});

function ship(id: string, disposition: number, system: Record<string, any> = {}) {
  const flags: Record<string, any> = {};
  const actor: any = {
    type: "battleframe-full-thrust.ship",
    system,
    getFlag: (_m: string, k: string) => flags[k],
    setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
    unsetFlag: async (_m: string, k: string) => void delete flags[k],
    update: vi.fn(async () => undefined),
    toggleStatusEffect: vi.fn(async () => undefined)
  };
  return { id, name: id, flags, actor, document: { disposition } };
}

function world(opts: { isGM?: boolean; ships: any[]; controlled?: any[]; target?: any; prompt?: () => Promise<unknown>; dice?: number[][] }) {
  const flags: Record<string, any> = {};
  const queue = [...(opts.dice ?? [])];
  const rollPool = vi.fn(async (count: number) => (queue.shift() ?? [1]).slice(0, count));
  const scene = {
    grid: { size: 50, distance: 1 },
    getFlag: (_m: string, k: string) => flags[k],
    setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
    unsetFlag: async (_m: string, k: string) => void delete flags[k]
  };
  const notifications = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const create = vi.fn(async () => undefined);
  vi.stubGlobal("CONFIG", { specialStatusEffects: { DEFEATED: "dead" } });
  vi.stubGlobal("game", {
    ...(globalThis as any).game,
    user: { isGM: opts.isGM ?? true, targets: { first: () => opts.target, [Symbol.iterator]: function* () { if (opts.target) yield opts.target; } } },
    battleframe: {
      dice: { rollPool },
      rounds: createRoundsApi(),
      measure: { between: () => ({ distance: 8 }) },
      facing: { bearingOf: () => 0 }
    },
    combats: { active: undefined }
  });
  vi.stubGlobal("canvas", { tokens: { placeables: opts.ships, controlled: opts.controlled ?? [] }, scene });
  vi.stubGlobal("ChatMessage", { create });
  vi.stubGlobal("ui", { notifications });
  if (opts.prompt) {
    vi.stubGlobal("foundry", { applications: { api: { DialogV2: { prompt: opts.prompt } } } });
  }
  return { flags, notifications, create, rollPool };
}

/** An attacker that is the active side's ship once the fire phase begins. */
async function openFirePhase(w: ReturnType<typeof world>, a: any, b: any) {
  (globalThis as any).game.battleframe.dice.rollPool.mockImplementationOnce(async () => [6]).mockImplementationOnce(async () => [1]);
  await beginFirePhaseAction();
  expect(w.flags.firePhase).toBeDefined();
  // side "1" rolled 6 and goes first
  expect(w.flags.firePhase.firstSideId).toBe("1");
  (globalThis as any).canvas.tokens.controlled = [a];
  void b;
}

const needleShip = (arcs = ["F"]) => ({ weapons: [{ kind: "needle", arcs, destroyed: false }] });
const salvoShip = (arcs = ["F"]) => ({ weapons: [{ kind: "salvo", arcs, destroyed: false, spent: false }] });
const targetSystem = () => ({ thrust: 4, fcs: 2, pds: 0, screens: 0, weapons: [] });

describe("needleAction", () => {
  async function setup(prompt: () => Promise<unknown>, dice: number[][] = [[6]]) {
    const a = ship("a1", 1, needleShip());
    const b = ship("b1", -1, targetSystem());
    const w = world({ ships: [a, b], target: b, prompt, dice: [] });
    await openFirePhase(w, a, b);
    const queue = [...dice];
    w.rollPool.mockImplementation(async (count: number) => (queue.shift() ?? [1]).slice(0, count));
    w.create.mockClear();
    w.rollPool.mockClear();
    return { a, b, w };
  }

  it("a cancelled system dialog fires nothing", async () => {
    const { b, w } = await setup(async () => null);
    await needleAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.create).not.toHaveBeenCalled();
    expect(b.actor.update).not.toHaveBeenCalled();
  });

  it("a closed (rejected) dialog fires nothing", async () => {
    const { w } = await setup(async () => {
      throw new Error("dismissed");
    });
    await needleAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.create).not.toHaveBeenCalled();
  });

  it("a confirmed system fires, hits on a 6 and posts a card", async () => {
    const { a, b, w } = await setup(async () => "drive");
    await needleAction();
    expect(w.rollPool).toHaveBeenCalled();
    const updates = JSON.stringify((b.actor.update.mock.calls as any[]).map((c) => c[0]));
    expect(updates).toContain("\"system.driveHits\":1"); // the dialog choice, not the "fcs" default
    expect(updates).toContain("\"system.fcsLost\":0"); // fcs untouched
    expect(w.create).toHaveBeenCalledTimes(1);
    expect(w.flags.firePhase.activatedIds).toEqual([]); // needle does not advance the order
    void a;
  });

  it("a 5 misses and changes nothing", async () => {
    const { b, w } = await setup(async () => "fcs", [[5]]);
    await needleAction();
    expect(b.actor.update).not.toHaveBeenCalled();
    expect(w.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a non-GM and rolls nothing", async () => {
    const a = ship("a1", 1, needleShip());
    const b = ship("b1", -1, targetSystem());
    const w = world({ isGM: false, ships: [a, b], controlled: [a], target: b, prompt: async () => "fcs" });
    await needleAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses outside the fire phase", async () => {
    const a = ship("a1", 1, needleShip());
    const b = ship("b1", -1, targetSystem());
    const w = world({ ships: [a, b], controlled: [a], target: b, prompt: async () => "fcs" });
    await needleAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.create).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("warns and does nothing with no target", async () => {
    const a = ship("a1", 1, needleShip());
    const w = world({ ships: [a], controlled: [a], target: undefined, prompt: async () => "fcs" });
    await needleAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });
});

describe("salvoAction", () => {
  it("launches a salvo, spends the launcher and posts a card", async () => {
    const a = ship("a1", 1, salvoShip());
    const b = ship("b1", -1, targetSystem());
    const w = world({ ships: [a, b], target: b });
    await openFirePhase(w, a, b);
    w.create.mockClear();
    w.rollPool.mockImplementation(async (count: number) => Array(count).fill(4));
    await salvoAction();
    expect(w.create).toHaveBeenCalledTimes(1);
    const payload = JSON.stringify((a.actor.update.mock.calls as any[]).map((c) => c[0]));
    expect(payload).toContain("spent"); // launcher marked spent
    expect(w.flags.firePhase.activatedIds).toEqual([]); // salvo does not advance the order
  });

  it("reports out-of-arc without spending the launcher", async () => {
    const a = ship("a1", 1, salvoShip(["A"]));
    const b = ship("b1", -1, targetSystem());
    const w = world({ ships: [a, b], target: b });
    await openFirePhase(w, a, b);
    w.create.mockClear();
    await salvoAction();
    expect(a.actor.update).not.toHaveBeenCalled();
    expect(w.create).toHaveBeenCalledTimes(1);
  });

  it("refuses the side that is not up", async () => {
    const a = ship("a1", 1, salvoShip());
    const b = ship("b1", -1, salvoShip());
    const w = world({ ships: [a, b], target: a });
    await openFirePhase(w, a, b);
    (globalThis as any).canvas.tokens.controlled = [b]; // side -1 is not up
    w.create.mockClear();
    await salvoAction();
    expect(b.actor.update).not.toHaveBeenCalled();
    expect(w.create).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });
});

describe("fireAction", () => {
  it("refuses outside the fire phase", async () => {
    const a = ship("a1", 1, { weapons: [] });
    const b = ship("b1", -1, targetSystem());
    const w = world({ ships: [a, b], controlled: [a], target: b });
    await fireAction();
    expect(w.create).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses the side that is not up and leaves the order untouched", async () => {
    const a = ship("a1", 1, { weapons: [] });
    const b = ship("b1", -1, { weapons: [] });
    const w = world({ ships: [a, b], target: a });
    await openFirePhase(w, a, b);
    (globalThis as any).canvas.tokens.controlled = [b];
    w.create.mockClear();
    await fireAction();
    expect(w.flags.firePhase.activatedIds).toEqual([]);
    expect(w.create).not.toHaveBeenCalled();
  });

  it("the active side's ship fires, posts a card and the order advances", async () => {
    const a = ship("a1", 1, { weapons: [] });
    const b = ship("b1", -1, { weapons: [] });
    const w = world({ ships: [a, b], target: b });
    await openFirePhase(w, a, b);
    w.create.mockClear();
    await fireAction();
    expect(w.create).toHaveBeenCalledTimes(2); // the fire report and the order announcement
    expect(w.flags.firePhase.activatedIds).toEqual(["a1"]);
  });
});
