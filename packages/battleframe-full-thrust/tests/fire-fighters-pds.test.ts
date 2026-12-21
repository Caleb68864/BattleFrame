import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireFighterGroupAtTarget, type FighterFireContext } from "../src/combat/fire-fighters";
import { withRules } from "./helpers/world";

let restoreFtWorld: () => void;
beforeEach(() => {
  restoreFtWorld = withRules();
});
afterEach(() => {
  restoreFtWorld();
  vi.unstubAllGlobals();
});

describe("fighter attacks use surviving PDS", () => {
  it.each([
    { label: "all PDS lost", system: { pds: 3, pdsLost: 3 }, expected: 0 },
    { label: "one PDS lost", system: { pds: 3, pdsLost: 1 }, expected: 2 },
    { label: "loss counter missing", system: { pds: 3 }, expected: 3 }
  ])("rolls $expected PDS dice when $label", async ({ system, expected }) => {
    vi.stubGlobal("CONFIG", { specialStatusEffects: { DEFEATED: "dead" } });
    const counts: number[] = [];
    const context: FighterFireContext = {
      measure: { between: () => ({ distance: 1 }) },
      facing: { bearingOf: () => 0 },
      dice: {
        rollPool: async (count) => {
          counts.push(count);
          return Array.from({ length: count }, () => 1);
        }
      }
    };
    const target = {
      token: {},
      system: {
        ...system,
        screens: 0,
        armour: { boxes: 0, damage: 0 },
        hull: { boxes: 18, damage: 0, rows: 3 },
        weapons: []
      },
      update: async () => undefined,
      toggleStatusEffect: async () => undefined
    };
    const group = { token: {}, system: { size: 6 } };

    await fireFighterGroupAtTarget({ group, target, context });

    expect(counts).toEqual(expected === 0 ? [6] : [expected, 6]);
  });
});
