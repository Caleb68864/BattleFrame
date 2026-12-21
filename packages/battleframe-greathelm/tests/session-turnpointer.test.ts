import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createRoundSession,
  restoreRoundSession,
  type RoundSessionKnight,
  type SerializedRoundSession
} from "../src/round/session";
import type { DiceApiLike, MeasureApiLike } from "../src/combat/clash";
import { withScenarioProfile } from "./helpers/world";

let restoreWorld: () => void;
beforeEach(() => {
  restoreWorld = withScenarioProfile();
});
afterEach(() => restoreWorld());

const dice: DiceApiLike = { async roll() { return { total: 6 }; } };
const measure: MeasureApiLike = { between: () => ({ distance: 100 }) };
const knight = (id: string, playerId: string): RoundSessionKnight => ({
  id,
  playerId,
  actor: { system: { damage: 0 }, async update() {} },
  token: { id }
});
const knights = [knight("a1", "a"), knight("b1", "b")];

function freshState(): SerializedRoundSession {
  const pools = new Map([
    ["a", [{ face: 6 as const }]],
    ["b", [{ face: 6 as const }]]
  ]);
  return createRoundSession({ knights, pools, firstPlayerId: "a", dice, measure }).serialize();
}

describe("restored turnPointer", () => {
  it.each([Number.NaN, -1, "x", 2.5, undefined, Infinity])("degrades %s to a playable round", async (bad) => {
    const state = { ...freshState(), turnPointer: bad as unknown as number };
    const session = restoreRoundSession({ knights, dice, measure }, state);
    const active = session.activePlayerId();
    expect(active).toBeDefined();
    const die = session.remainingDice().find((d) => d.playerId === active)!;
    await expect(session.spendDie(die.id, active === "a" ? "a1" : "b1")).resolves.toBeUndefined();
  });

  it("keeps a valid pointer", () => {
    const state = { ...freshState(), turnPointer: 1 };
    expect(restoreRoundSession({ knights, dice, measure }, state).serialize().turnPointer).toBe(1);
  });

  it("reduces a too-large integer modulo the player count", () => {
    const state = { ...freshState(), turnPointer: 5 };
    expect(restoreRoundSession({ knights, dice, measure }, state).serialize().turnPointer).toBe(1);
  });
});
