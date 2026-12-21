import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoundsApi } from "../../battleframe/src/rounds/activation";
import { beginFirePhaseAction, doneFiringAction, holdShipAction, mayShowDoneFiring } from "../src/ui/round-control";
import { withRules } from "./helpers/world";

/** Fire-order completion and per-action handlers, driven through the REAL engine activation order. Mocked Foundry only. */
let restoreRules: () => void;
beforeEach(() => {
  restoreRules = withRules();
});
afterEach(() => {
  restoreRules();
  vi.unstubAllGlobals();
});

function ship(id: string, disposition: number) {
  const flags: Record<string, any> = {};
  return {
    id,
    name: id,
    flags,
    actor: {
      type: "battleframe-full-thrust.ship",
      system: {},
      getFlag: (_m: string, k: string) => flags[k],
      setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
      unsetFlag: async (_m: string, k: string) => void delete flags[k]
    },
    document: { disposition }
  };
}

function world(opts: { isGM?: boolean; ships: any[]; controlled?: any[]; flags?: Record<string, any>; rolls?: number[][] }) {
  const flags = opts.flags ?? {};
  const rolls = opts.rolls ?? [[5], [2]];
  const scene = {
    grid: { size: 50, distance: 1 },
    getFlag: (_m: string, k: string) => flags[k],
    setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
    unsetFlag: async (_m: string, k: string) => void delete flags[k]
  };
  const notifications = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const create = vi.fn(async () => undefined);
  vi.stubGlobal("game", {
    ...(globalThis as any).game,
    user: { isGM: opts.isGM ?? true },
    battleframe: { dice: { rollPool: vi.fn(async () => rolls.shift() ?? [1]) }, rounds: createRoundsApi() },
    combats: { active: undefined }
  });
  vi.stubGlobal("canvas", { tokens: { placeables: opts.ships, controlled: opts.controlled ?? [] }, scene });
  vi.stubGlobal("ChatMessage", { create });
  vi.stubGlobal("ui", { notifications });
  return { flags, notifications, create };
}

describe("fire order completion via doneFiringAction", () => {
  it("runs both sides through the order and clears the fire phase after the last ship", async () => {
    const a = ship("a1", 1);
    const b = ship("b1", -1);
    const w = world({ ships: [a, b], rolls: [[5], [2]] }); // side "1" rolls 5, side "-1" rolls 2
    await beginFirePhaseAction();
    const first = w.flags.firePhase.firstSideId as string;
    const [firstShip, secondShip] = first === "1" ? [a, b] : [b, a];

    (globalThis as any).canvas.tokens.controlled = [firstShip];
    await doneFiringAction();
    expect(w.flags.firePhase).toBeDefined();
    expect(w.flags.firePhase.activatedIds).toEqual([firstShip.id]);

    (globalThis as any).canvas.tokens.controlled = [secondShip];
    await doneFiringAction();
    expect(w.flags.firePhase).toBeUndefined();
  });

  it("refuses a ship whose side is not up, and leaves the order untouched", async () => {
    const a = ship("a1", 1);
    const b = ship("b1", -1);
    const w = world({ ships: [a, b] });
    await beginFirePhaseAction();
    const first = w.flags.firePhase.firstSideId as string;
    const notUp = first === "1" ? b : a;
    (globalThis as any).canvas.tokens.controlled = [notUp];
    await doneFiringAction();
    expect(w.flags.firePhase.activatedIds).toEqual([]);
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses outside the fire phase", async () => {
    const a = ship("a1", 1);
    const w = world({ ships: [a], controlled: [a] });
    await doneFiringAction();
    expect(w.flags.firePhase).toBeUndefined();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses a non-GM", async () => {
    const a = ship("a1", 1);
    const w = world({ isGM: false, ships: [a], controlled: [a], flags: { firePhase: { firstSideId: "1", activatedIds: [], priorityPointer: 0, mainPointer: 0 } } });
    await doneFiringAction();
    expect(w.flags.firePhase.activatedIds).toEqual([]);
  });

  it("requires exactly one controlled ship", async () => {
    const a = ship("a1", 1);
    const b = ship("b1", -1);
    const w = world({ ships: [a, b], controlled: [a, b] });
    await doneFiringAction();
    expect(w.notifications.warn).toHaveBeenCalled();
  });
});

describe("mayShowDoneFiring", () => {
  it("is true only for an unfired ship of the active side", async () => {
    const a = ship("a1", 1);
    const b = ship("b1", -1);
    const w = world({ ships: [a, b] });
    expect(mayShowDoneFiring(a)).toBe(false); // no fire phase yet
    await beginFirePhaseAction();
    const first = w.flags.firePhase.firstSideId as string;
    const [up, down] = first === "1" ? [a, b] : [b, a];
    expect(mayShowDoneFiring(up)).toBe(true);
    expect(mayShowDoneFiring(down)).toBe(false);
  });
});

describe("holdShipAction", () => {
  it("toggles the held flag on and off", async () => {
    const a = ship("a1", 1);
    world({ ships: [a], controlled: [a] });
    await holdShipAction();
    expect(a.flags.held).toBe(true);
    await holdShipAction();
    expect(a.flags.held).toBeUndefined();
  });
});
