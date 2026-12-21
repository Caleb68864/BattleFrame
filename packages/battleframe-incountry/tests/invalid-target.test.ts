import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withDieSize } from "./helpers/world";
import { createRoundsApi } from "../../battleframe/src/rounds/activation";
import { beginRound, resolveActivation, type RoundControlUnit } from "../src/ui/round-control";
import type { UnitSystemData } from "../src/data/unit-state";

let restore: () => void;
beforeEach(() => {
  restore = withDieSize();
});
afterEach(() => {
  restore();
});

const sys = (extra: Partial<UnitSystemData> = {}): UnitSystemData => ({
  modelCount: 2, modelsRemaining: 2, move: 6, morale: 6, attackClear: 7, attackCover: 5,
  armorModifier: 3, armorDice: 1, suppressed: false,
  weapons: [{ name: "Carbine", count: 1, dmg: 2, attackDice: 2, owDice: 1 }],
  ...extra
});
const unit = (id: string, sideId: string, s: UnitSystemData): RoundControlUnit => ({ id, name: id, sideId, actor: { system: s } });

function dice() {
  const roll = vi.fn(async () => ({ total: 1 }));
  const rollPool = vi.fn(async (n: number) => Array(n).fill(1));
  return { roll, rollPool } as never;
}

describe("resolveActivation refuses an invalid target without spending the activation", () => {
  async function start(units: RoundControlUnit[]) {
    const seed = { roll: async () => ({ total: 1 }), rollPool: async (n: number) => Array(n).fill(1) } as never;
    // Force side A first (lower wins): A rolls 1, B rolls 5.
    let i = 0;
    const faces = [1, 5];
    const d = { roll: async () => ({ total: faces[i++] ?? 1 }), rollPool: seed.rollPool } as never;
    return beginRound({ units, dice: d, roundsApi: createRoundsApi(), rng: () => 0 });
  }

  it.each([
    ["a friendly unit", (u: RoundControlUnit[]) => u[1]],
    ["the attacker itself", (u: RoundControlUnit[]) => u[0]],
    ["a wiped enemy", (u: RoundControlUnit[]) => u[3]]
  ])("%s", async (_name, pick) => {
    const units = [
      unit("a1", "A", sys()),
      unit("a2", "A", sys()),
      unit("b1", "B", sys()),
      unit("b2", "B", sys({ modelsRemaining: 0 }))
    ];
    const { order } = await start(units);
    expect(order.activeSideId()).toBe("A");
    const d = dice() as any;
    const applyState = vi.fn();
    await expect(
      resolveActivation({ order, attacker: units[0], target: pick(units), dice: d, units, applyState })
    ).rejects.toThrow();
    expect(d.roll).not.toHaveBeenCalled();
    expect(d.rollPool).not.toHaveBeenCalled();
    expect(applyState).not.toHaveBeenCalled();
    expect(order.isActivated?.("a1") ?? false).toBe(false);
  });
});

describe("Activate Unit glue with only an invalid target picked", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("warns and spends nothing when the only target is a friendly unit", async () => {
    const { activateSelectedControl } = await import("../src/ui/round-control");
    const mk = (id: string, disposition: number) => ({
      id,
      actor: { id, name: id, type: "battleframe-incountry.unit", system: sys() },
      document: { id, disposition }
    });
    const attacker = mk("a1", 1);
    const friend = mk("a2", 1);
    const enemy = mk("b1", -1);
    const units = [attacker, friend, enemy].map((t) => unit(t.id, t.document.disposition > 0 ? "friendly" : "hostile", t.actor.system));
    const rounds = createRoundsApi();
    const faces = [1, 5];
    let i = 0;
    const { order } = await beginRound({
      units,
      dice: { roll: async () => ({ total: faces[i++] ?? 1 }), rollPool: async (n: number) => Array(n).fill(1) } as never,
      roundsApi: rounds,
      rng: () => 0
    });
    const flags: Record<string, unknown> = { round: order.serialize() };
    const setFlag = vi.fn(async () => undefined);
    const combat = { getFlag: (_s: string, k: string) => flags[k], setFlag, unsetFlag: vi.fn() };
    const d = dice() as any;
    const warn = vi.fn();
    vi.stubGlobal("game", {
      user: { isGM: true, targets: new Set([friend]) },
      battleframe: { dice: d, rounds },
      combat,
      combats: { active: combat, contents: [combat] }
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [attacker], placeables: [attacker, friend, enemy] } });
    vi.stubGlobal("ui", { notifications: { info: vi.fn(), warn, error: vi.fn() } });

    await activateSelectedControl();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(d.roll).not.toHaveBeenCalled();
    expect(setFlag).not.toHaveBeenCalled();
  });
});
