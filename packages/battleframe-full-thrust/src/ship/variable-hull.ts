/**
 * Fleet Book 1 OPTIONAL variable hull strength (roadmap P2 #19). The Fleet Book
 * alternative to FT2's fixed Military/Merchant damage rule: hull boxes become a
 * purchasable design choice. An opt-in layer -- it does NOT change the FT2 fixed
 * model in ship/hull.ts (warshipDamagePoints) or ship/design.ts. The row/threshold
 * layout reuses ship/hull.ts rowBoundaries so the damage-track structure is shared.
 *
 * Source (user's "Variable Hull Strength" note): (rule text removed; see the rulebook) The five
 * grades take N/N/N percent of MASS. (rule text removed; see the rulebook)
 *
 * ASSUMPTIONS (flagged, not invented):
 *  - The note's worked example is a MASS-60 ship, where every grade's percentage
 *    is a whole number of boxes. It does not state how a fractional box count
 *    rounds. We use nearest-integer rounding (Math.round); if the intent was
 *    floor/ceil this is a one-line change.
 *  - Points cost is derived straight from the note ((rule text removed; see the rulebook)) and, since
 *    boxes == MASS used, equals 2 x boxes -- independent of the total MASS. The
 *    total MASS only bounds which grades/box counts are legal (10-50 percent).
 */

import { rowBoundaries, shipClass, thresholdRows, warshipDamagePoints } from "./hull";
import { requireRules } from "../rules-profile";
import { HULL_GRADES, type HullGrade } from "../constants";

export { HULL_GRADES, type HullGrade };

/**
 * Hull (damage) box count for a chosen grade on a ship of `totalMass`: the grade's
 * percentage of the total MASS (rounded to a whole box -- see the file's rounding
 * assumption). Under this system that box count is also the MASS spent on the hull.
 */
export function hullBoxesForGrade(totalMass: number, grade: HullGrade): number {
  const percentage = requireRules().variableHullGradePercent[grade];
  if (!Number.isFinite(percentage)) {
    throw new Error(`Variable hull percentage is missing or invalid for grade "${grade}"`);
  }
  return Math.round((totalMass * percentage) / 100);
}

/**
 * The MASS a chosen hull-box count consumes. In this system the box count IS the
 * MASS figure, so this is the identity -- named for the callers that reason about
 * the ship's MASS budget rather than its damage track.
 */
export function variableHullMassUsed(boxes: number): number {
  return boxes;
}

/**
 * Points cost of a chosen hull-box count: 2 x the MASS used, and MASS used == the
 * box count, so 2 x boxes. (Every grade costs the same per box; toughness is paid
 * for in MASS, not in a higher points multiplier.)
 */
export function variableHullPointsCost(boxes: number): number {
  return requireRules().variableHullPointsPerMass * boxes;
}

/**
 * Points cost of a grade on a ship of `totalMass`: the cost of the box count that
 * grade yields. Convenience over hullBoxesForGrade + variableHullPointsCost.
 */
export function hullPointsForGrade(totalMass: number, grade: HullGrade): number {
  return variableHullPointsCost(hullBoxesForGrade(totalMass, grade));
}

/**
 * The damage-track layout for a variable box count: cumulative box counts at which
 * each of the `rows` (default 4) completes, reusing ship/hull.ts rowBoundaries so
 * uneven boxes go into the upper rows (Fleet Book) exactly as the fixed FT2 track
 * does. The last entry equals `boxes` (destruction).
 */
export function variableHullLayout(boxes: number, rows: number = requireRules().variableHullRows): number[] {
  return rowBoundaries(boxes, rows);
}

/**
 * The hull track a ship of `totalMass` gets for a grade: the grade's boxes on the
 * variable-hull rows, or with no grade the fixed FT2 track (warship boxes, rows by
 * class). The one derivation fleet import and the ship sheet both use. An unknown
 * grade counts as none.
 */
export function hullTrackForGrade(totalMass: number, grade: string | undefined): { boxes: number; rows: number } {
  if (grade && (HULL_GRADES as readonly string[]).includes(grade)) {
    return { boxes: hullBoxesForGrade(totalMass, grade as HullGrade), rows: requireRules().variableHullRows };
  }
  return { boxes: warshipDamagePoints(totalMass), rows: thresholdRows(shipClass(totalMass)) };
}
