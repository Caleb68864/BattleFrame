import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { plotAction } from "../src/ui/round-control";
import { withRules } from "./helpers/world";

let restoreRules: () => void;
beforeEach(() => {
  restoreRules = withRules();
});
afterEach(() => {
  restoreRules();
  vi.unstubAllGlobals();
});

function setup(prompt: () => Promise<unknown>) {
  const flags: Record<string, any> = {};
  const token: any = {
    id: "s1",
    name: "s1",
    actor: {
      type: "battleframe-full-thrust.ship",
      system: { velocity: 0, course: 3, thrust: 6 },
      setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v)
    },
    document: { x: 0, y: 0, parent: { grid: { size: 50, distance: 1 } } }
  };
  vi.stubGlobal("game", { ...(globalThis as any).game, user: { isGM: true } });
  vi.stubGlobal("canvas", { tokens: { controlled: [token], placeables: [token] }, scene: { grid: { size: 50, distance: 1 } } });
  vi.stubGlobal("foundry", { applications: { api: { DialogV2: { prompt } } } });
  vi.stubGlobal("ui", { notifications: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
  return flags;
}

describe("plotAction", () => {
  it("records nothing when the dialog is cancelled (null)", async () => {
    const flags = setup(async () => null);
    await plotAction();
    expect(flags.plottedOrder).toBeUndefined();
  });

  it("records nothing when the dialog rejects (closed)", async () => {
    const flags = setup(async () => {
      throw new Error("dismissed");
    });
    await plotAction();
    expect(flags.plottedOrder).toBeUndefined();
  });

  it("records a confirmed order", async () => {
    const flags = setup(async () => "+2");
    await plotAction();
    expect(flags.plottedOrder).toBe("+2");
  });
});

describe("cancelling other dialogs does nothing", () => {
  function shipWorld(prompt: () => Promise<unknown>) {
    const sceneFlags: Record<string, any> = {};
    const docUpdate = vi.fn(async () => undefined);
    const actorFlags: Record<string, any> = {};
    const token: any = {
      id: "s1",
      name: "s1",
      w: 50,
      actor: {
        type: "battleframe-full-thrust.ship",
        system: { velocity: 0, course: 3, thrust: 6, vx: 4, vy: 0 },
        setFlag: async (_m: string, k: string, v: unknown) => void (actorFlags[k] = v)
      },
      document: { x: 0, y: 0, disposition: 1, update: docUpdate, parent: { grid: { size: 50, distance: 1 } } }
    };
    const scene = {
      grid: { size: 50, distance: 1 },
      getFlag: (_m: string, k: string) => sceneFlags[k],
      setFlag: async (_m: string, k: string, v: unknown) => void (sceneFlags[k] = v),
      unsetFlag: async (_m: string, k: string) => void delete sceneFlags[k]
    };
    vi.stubGlobal("game", { ...(globalThis as any).game, user: { isGM: true }, combats: { active: undefined } });
    vi.stubGlobal("canvas", { tokens: { controlled: [token], placeables: [token] }, scene });
    vi.stubGlobal("foundry", { applications: { api: { DialogV2: { prompt } } } });
    vi.stubGlobal("ui", { notifications: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    return { sceneFlags, docUpdate, actorFlags };
  }

  it("a cancelled missile launch launches nothing", async () => {
    const { launchMissileAction } = await import("../src/ui/round-control");
    const w = shipWorld(async () => null);
    await launchMissileAction();
    expect(w.sceneFlags.activeMissiles).toBeUndefined();
    expect(Object.keys(w.sceneFlags)).toEqual([]);
  });

  it("a rejected (closed) missile dialog launches nothing", async () => {
    const { launchMissileAction } = await import("../src/ui/round-control");
    const w = shipWorld(async () => {
      throw new Error("dismissed");
    });
    await launchMissileAction();
    expect(Object.keys(w.sceneFlags)).toEqual([]);
  });

  it("a confirmed missile launch still launches", async () => {
    const { launchMissileAction } = await import("../src/ui/round-control");
    const w = shipWorld(async () => ({ warhead: "normal", system: "fcs" }));
    await launchMissileAction();
    expect(Object.keys(w.sceneFlags).length).toBe(1);
  });

  it("a cancelled vector move does not move the ship", async () => {
    const { vectorMoveAction } = await import("../src/ui/round-control");
    const w = shipWorld(async () => null);
    await vectorMoveAction();
    expect(w.docUpdate).not.toHaveBeenCalled();
  });

  it("a rejected (closed) vector dialog does not move the ship", async () => {
    const { vectorMoveAction } = await import("../src/ui/round-control");
    const w = shipWorld(async () => {
      throw new Error("dismissed");
    });
    await vectorMoveAction();
    expect(w.docUpdate).not.toHaveBeenCalled();
  });
});
