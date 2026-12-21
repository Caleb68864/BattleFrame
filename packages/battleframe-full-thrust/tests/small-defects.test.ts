import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveWeaponFire, type WeaponMount } from "../src/combat/fire";
import { rowBoundaries } from "../src/ship/hull";
import { withRules } from "./helpers/world";

let restoreFtWorld: () => void;
beforeEach(() => {
  restoreFtWorld = withRules();
});
afterEach(() => restoreFtWorld());

describe("rowBoundaries with a non-finite row count", () => {
  it.each([Infinity, NaN, -Infinity])("treats %s as a single row and terminates", (rows) => {
    expect(rowBoundaries(12, rows)).toEqual([12]);
  });
});

describe("K-gun with no penetration die returned", () => {
  it("scores no hit instead of a doubled face-0 hit", async () => {
    const weapons: WeaponMount[] = [{ kind: "kgun", weaponClass: 3, arcs: ["F"] }];
    const queue: number[][] = [[5], []];
    const result = await resolveWeaponFire({
      weapons,
      distanceMu: 10,
      bearing: 0,
      targetScreenLevel: 0,
      dice: { rollPool: async (count: number) => (queue.shift() ?? []).slice(0, count) }
    });
    expect(result.piercingHits).toEqual([]);
    expect(result.shots[0].damage).toBe(0);
  });
});
