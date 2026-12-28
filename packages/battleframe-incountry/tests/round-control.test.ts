import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withDieSize } from "./helpers/world";
import {
  createRoundsApi,
  type RoundsApi
} from "../../battleframe/src/rounds/activation";
import {
  addSceneControl,
  beginRound,
  checkVictoryInx,
  resolveActivation,
  rollInitiativeInx,
  type RoundControlUnit
} from "../src/ui/round-control";
import type { DiceApiLike } from "../src/combat/resolve";
import type { UnitSystemData } from "../src/data/unit-state";

/**
 * The activation control's testable core, exercised end to end through the real
 * engine rounds API. The Foundry glue below the core in the module is not
 * covered here (it needs a canvas) -- these tests guard the round flow: roll
 * initiative, build the order, resolve an attack, apply casualties, and read the
 * victory.
 */

const roundsApi: RoundsApi = createRoundsApi();

function fakeDice(faces: number[]): DiceApiLike {
  const queue = [...faces];
  return {
    async roll() {
      const value = queue.shift();
      if (value === undefined) {
        throw new Error("fakeDice ran out of faces");
      }
      return { total: value };
    },
    async rollPool(count: number) {
      if (count <= 0) {
        return [];
      }
      const out = queue.splice(0, count);
      if (out.length < count) {
        throw new Error("fakeDice ran out of faces");
      }
      return out;
    }
  };
}

function system(extra: Partial<UnitSystemData> = {}): UnitSystemData {
  return {
    modelCount: 2,
    modelsRemaining: 2,
    move: 6,
    morale: 6,
    attackClear: 7,
    attackCover: 5,
    armorModifier: 3,
    armorDice: 1,
    suppressed: false,
    weapons: [{ name: "Carbine", count: 1, dmg: 2, attackDice: 2, owDice: 1 }],
    ...extra
  };
}

function unit(id: string, sideId: string, sys: UnitSystemData): RoundControlUnit {
  return { id, name: id, sideId, actor: { system: sys } };
}

describe("rollInitiativeInx — low wins, reroll ties", () => {
  // No die ships with the module; a rolling test supplies one, like a user.
  let restoreWorld: () => void;
  beforeEach(() => {
    restoreWorld = withDieSize();
  });
  afterEach(() => {
    restoreWorld();
  });

  it("the lower d10 takes initiative", async () => {
    const dice = fakeDice([2, 8]); // A rolls 2, B rolls 8 -> A first
    const { firstSideId } = await rollInitiativeInx(["A", "B"], dice);
    expect(firstSideId).toBe("A");
  });

  it("rerolls a tie then resolves", async () => {
    const dice = fakeDice([5, 5, 3, 9]); // tie, then A=3 B=9 -> A
    const { firstSideId, rerolls } = await rollInitiativeInx(["A", "B"], dice);
    expect(firstSideId).toBe("A");
    expect(rerolls).toBe(1);
  });
});

describe("checkVictoryInx", () => {
  it("declares the side with survivors the winner when the other is wiped", () => {
    const a = unit("a1", "A", system({ modelsRemaining: 2 }));
    const b = unit("b1", "B", system({ modelsRemaining: 0 }));
    expect(checkVictoryInx([a, b])).toEqual({ result: "winner", sideId: "A" });
  });

  it("continues while both sides hold models", () => {
    const a = unit("a1", "A", system({ modelsRemaining: 1 }));
    const b = unit("b1", "B", system({ modelsRemaining: 1 }));
    expect(checkVictoryInx([a, b])).toEqual({ result: "continue" });
  });
});

describe("beginRound + resolveActivation — a played round to victory", () => {
  // No die ships with the module; a rolling test supplies one, like a user.
  let restoreWorld: () => void;
  beforeEach(() => {
    restoreWorld = withDieSize();
  });
  afterEach(() => {
    restoreWorld();
  });

  it("A activates, wipes B's last model, and the round reads A as winner", async () => {
    const a1 = unit("a1", "A", system({ modelsRemaining: 2 }));
    const b1 = unit("b1", "B", system({ modelsRemaining: 1 }));
    const units = [a1, b1];

    // initiative A=2,B=8 -> A; attack faces 3,4 (both hit vs 7, total 7 +2 = 9);
    // armor roll 1 -> 5 <= 9 -> B's last model dies (unit wiped, no suppression).
    const dice = fakeDice([2, 8, 3, 4, 1]);
    const applied: Array<{ id: string; modelsRemaining: number; suppressed: boolean }> = [];

    const { order, firstSideId } = await beginRound({
      units,
      dice,
      roundsApi,
      rng: () => 0
    });
    expect(firstSideId).toBe("A");

    const result = await resolveActivation({
      order,
      attacker: a1,
      target: b1,
      dice,
      units,
      applyState: (u, state) => {
        applied.push({ id: u.id, ...state });
        u.actor.system.modelsRemaining = state.modelsRemaining;
        u.actor.system.suppressed = state.suppressed;
      }
    });

    expect(result.attack?.targetDestroyed).toBe(true);
    expect(applied).toEqual([{ id: "b1", modelsRemaining: 0, suppressed: false }]);
    expect(result.roundComplete).toBe(true);
    expect(result.victory).toEqual({ result: "winner", sideId: "A" });
  });

  it("an attack that kills one of two models suppresses the survivor; the round continues", async () => {
    const a1 = unit("a1", "A", system({ modelsRemaining: 2, attackClear: 6 }));
    const b1 = unit(
      "b1",
      "B",
      system({ modelsRemaining: 2, morale: 4, armorType: "unarmored", attackClear: 6 })
    );
    const units = [a1, b1];
    const apply = (
      u: RoundControlUnit,
      s: { modelsRemaining: number; suppressed: boolean }
    ) => {
      u.actor.system.modelsRemaining = s.modelsRemaining;
      u.actor.system.suppressed = s.suppressed;
    };

    // init A=2,B=8 -> A first.
    // a1 -> b1: faces 3,4 hit vs 6 -> total 7 +2 = 9; armor 1 -> 5 <= 9 -> one model
    //   dies (b1 -> 1, survives); suppression 7 > morale 4 -> suppressed.
    // b1 -> a1: faces 6,5 hit vs 6 -> total 11 +2 = 13; armor 2 -> 6 <= 13 -> a1 -> 1;
    //   suppression 8 > morale 6 -> suppressed. Both sides keep a model -> continue.
    const dice = fakeDice([2, 8, 3, 4, 1, 7, 6, 5, 2, 8]);

    const { order } = await beginRound({ units, dice, roundsApi, rng: () => 0 });

    const r1 = await resolveActivation({ order, attacker: a1, target: b1, dice, units, applyState: apply });
    expect(r1.attack?.targetDestroyed).toBe(false);
    expect(b1.actor.system.modelsRemaining).toBe(1);
    expect(b1.actor.system.suppressed).toBe(true);
    expect(r1.roundComplete).toBe(false);

    const r2 = await resolveActivation({ order, attacker: b1, target: a1, dice, units, applyState: apply });
    expect(a1.actor.system.modelsRemaining).toBe(1);
    expect(r2.roundComplete).toBe(true);
    expect(r2.victory).toEqual({ result: "continue" });
  });

  it("throws when a side activates out of turn", async () => {
    const a1 = unit("a1", "A", system());
    const b1 = unit("b1", "B", system());
    const dice = fakeDice([2, 8]); // A first
    const { order } = await beginRound({ units: [a1, b1], dice, roundsApi, rng: () => 0 });

    await expect(
      resolveActivation({ order, attacker: b1, target: a1, dice, units: [a1, b1] })
    ).rejects.toThrow();
  });

  it("posts an attack-outcome card via the injected postCard seam when an attack resolves", async () => {
    const a1 = unit("a1", "A", system({ modelsRemaining: 2 }));
    const b1 = unit("b1", "B", system({ modelsRemaining: 1 }));
    const units = [a1, b1];
    const dice = fakeDice([2, 8, 3, 4, 1]); // A first; a1 wipes b1's last model
    const posted: Array<{ title?: string; lines?: readonly string[]; cssClass?: string }> = [];

    const { order } = await beginRound({ units, dice, roundsApi, rng: () => 0 });
    await resolveActivation({
      order,
      attacker: a1,
      target: b1,
      dice,
      units,
      postCard: (spec) => {
        posted.push(spec);
      }
    });

    expect(posted).toHaveLength(1);
    expect(posted[0].cssClass).toBe("incountry-attack-report");
    expect(posted[0].title).toContain("a1");
    expect(posted[0].title).toContain("b1");
    expect((posted[0].lines ?? []).join("").toLowerCase()).toContain("wiped");
  });

  it("a chat card that fails to post does not abort the activation (a retry would attack twice)", async () => {
    const a1 = unit("a1", "A", system({ modelsRemaining: 2 }));
    const b1 = unit("b1", "B", system({ modelsRemaining: 1 }));
    const units = [a1, b1];
    const dice = fakeDice([2, 8, 3, 4, 1]); // A first; a1 wipes b1's last model
    const { order } = await beginRound({ units, dice, roundsApi, rng: () => 0 });
    const result = await resolveActivation({
      order,
      attacker: a1,
      target: b1,
      dice,
      units,
      postCard: async () => {
        throw new Error("chat create failed");
      }
    });
    expect(result.attack).toBeDefined();
    expect(order.isActivated("a1")).toBe(true);
  });

  it("posts a round-over card when the round ends, not only a GM-side toast", async () => {
    const a1 = unit("a1", "A", system());
    const b1 = unit("b1", "B", system());
    const units = [a1, b1];
    const dice = fakeDice([2, 8]); // A first
    const posted: Array<{ title?: string; lines?: readonly string[]; cssClass?: string }> = [];
    const postCard = (spec: { title?: string; lines?: readonly string[]; cssClass?: string }): void => {
      posted.push(spec);
    };

    const { order } = await beginRound({ units, dice, roundsApi, rng: () => 0 });
    await resolveActivation({ order, attacker: a1, dice, units, postCard });
    expect(posted).toHaveLength(0);

    const result = await resolveActivation({ order, attacker: b1, dice, units, postCard });

    expect(result.roundComplete).toBe(true);
    expect(posted).toHaveLength(1);
    expect(posted[0].cssClass).toBe("incountry-victory");
    expect(posted[0].title).toBe("Round over");
  });

  it("does not post a card when there is no attack (no target)", async () => {
    const a1 = unit("a1", "A", system());
    const b1 = unit("b1", "B", system());
    const units = [a1, b1];
    const dice = fakeDice([2, 8]); // A first
    let posts = 0;

    const { order } = await beginRound({ units, dice, roundsApi, rng: () => 0 });
    await resolveActivation({
      order,
      attacker: a1,
      target: null,
      dice,
      units,
      postCard: () => {
        posts += 1;
      }
    });

    expect(posts).toBe(0);
  });
});

describe("addSceneControl — player-driven ready-to-advance tool", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers a player-visible Ready toggle first, alongside the GM tools (array payload)", () => {
    vi.stubGlobal("game", { user: { isGM: true } });
    const controls: any[] = [];
    addSceneControl(controls);

    expect(controls).toHaveLength(1);
    // The control group itself must be visible to every player so the Ready
    // toggle reaches non-GMs.
    expect(controls[0].visible).toBe(true);
    const tools = controls[0].tools as any[];
    const names = tools.map((t) => t.name);
    expect(names[0]).toBe("incountry-ready");
    expect(names).toContain("incountry-run-round");
    expect(names).toContain("incountry-activate");

    const ready = tools.find((t) => t.name === "incountry-ready");
    expect(ready.toggle).toBe(true);
    expect(ready.visible).toBe(true);
  });

  it("exposes the Ready tool under the keyed-record payload shape, hiding GM tools from a player", () => {
    vi.stubGlobal("game", { user: { isGM: false } });
    const controls: Record<string, any> = {};
    addSceneControl(controls);

    const control = controls["battleframe-incountry"];
    expect(control).toBeDefined();
    expect(control.visible).toBe(true);
    expect(control.tools["incountry-ready"]).toBeDefined();
    expect(control.tools["incountry-ready"].visible).toBe(true);
    // A non-GM player still sees the group + Ready tool, but the GM tools are hidden.
    expect(control.tools["incountry-run-round"].visible).toBe(false);
  });
});
