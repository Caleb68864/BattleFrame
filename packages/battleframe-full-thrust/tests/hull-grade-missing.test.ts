import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseFleet } from "../src/data/fleet-import";
import { hullBoxesForGrade } from "../src/ship/variable-hull";
import { withRules, SCENARIO_RULES } from "./helpers/world";
import { BLANK_PROFILE } from "../src/rules-profile";

let restoreFtWorld: () => void;
beforeEach(() => {
  restoreFtWorld = withRules();
});
afterEach(() => {
  restoreFtWorld();
});

describe("missing variable hull grade percentages", () => {
  it("throws a clear error for a grade with no finite percentage", () => {
    withRules({ ...BLANK_PROFILE, ...SCENARIO_RULES, variableHullGradePercent: { average: 30 } });
    expect(() => hullBoxesForGrade(60, "super")).toThrow(/super/);
  });

  it("reports a missing grade as an import error and never creates a NaN hull", () => {
    withRules({ ...BLANK_PROFILE, ...SCENARIO_RULES, variableHullGradePercent: { average: 30 } });
    const result = parseFleet({ ships: [{ name: "Missing Grade", mass: 60, hullGrade: "super" }] });
    expect(result.ships).toEqual([]);
    expect(result.errors.join(" ")).toMatch(/Missing Grade.*super/);
    expect(JSON.stringify(result)).not.toMatch(/NaN/);
  });

  it("uses a present grade percentage as before", () => {
    withRules({ ...BLANK_PROFILE, ...SCENARIO_RULES, variableHullGradePercent: { average: 30 } });
    expect(hullBoxesForGrade(60, "average")).toBe(18);
  });

  it("still imports a ship with an explicit hull and an unmapped grade", () => {
    withRules({ ...BLANK_PROFILE, ...SCENARIO_RULES, variableHullGradePercent: { average: 30 } });
    const result = parseFleet({ ships: [{ name: "Explicit", mass: 60, hullGrade: "super", hull: { boxes: 20, rows: 4 } }] });
    expect(result.ships).toHaveLength(1);
    expect(result.ships[0].system.hull.boxes).toBe(20);
    expect(result.ships[0].system.hull.rows).toBe(SCENARIO_RULES.variableHullRows);
  });
});
