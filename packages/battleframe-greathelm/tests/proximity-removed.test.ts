import { describe, expect, it } from "vitest";
import { MODULE_ID } from "../src/constants";
import { findDefenderInBaseContact, nearestEnemy, type RoundKnight } from "../src/ui/round-control";
import type { MeasureApiLike } from "../src/combat/clash";

function knight(id: string, playerId: string, fled = false): RoundKnight {
  return {
    id,
    playerId,
    token: { id },
    actor: { system: { damage: 0 }, flags: fled ? { [MODULE_ID]: { fled: true } } : {}, async update() {} }
  } as unknown as RoundKnight;
}

const distances: Record<string, number> = { removed: 0.3, living: 2 };
const measure: MeasureApiLike = {
  between: (_a, b) => ({ distance: distances[(b as { id: string }).id] ?? 99 })
};

describe("proximity helpers skip removed knights", () => {
  const attacker = knight("me", "a");
  const removed = knight("removed", "b", true);
  const living = knight("living", "b");

  it("nearestEnemy returns the next living knight", () => {
    expect(nearestEnemy(attacker, [attacker, removed, living], measure)?.knight.id).toBe("living");
  });

  it("nearestEnemy returns none when only removed enemies remain", () => {
    expect(nearestEnemy(attacker, [attacker, removed], measure)).toBeUndefined();
  });

  it("findDefenderInBaseContact ignores a removed knight in contact", () => {
    expect(findDefenderInBaseContact(attacker, [attacker, removed], measure)).toBeUndefined();
  });
});
