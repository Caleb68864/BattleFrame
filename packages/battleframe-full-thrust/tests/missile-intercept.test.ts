import { describe, expect, it } from "vitest";
import { buildMissileReportHtml, missileSurvives } from "../src/ui/round-control";
import type { MissileAttackReport } from "../src/combat/missile";

describe("intercepted missiles", () => {
  it("reports point defence interception before the no-strike outcome", () => {
    const report: MissileAttackReport = {
      attacked: false,
      warhead: "normal",
      intercepted: true,
      totalDamage: 0,
      destroyed: false,
      thresholdsCrossed: [],
      systemsKnockedOut: 0
    };

    const html = buildMissileReportHtml(report, "Target");
    expect(html.toLowerCase()).toContain("point defence destroyed the missile");
    expect(html.toLowerCase()).not.toContain("no strike");
  });

  it("removes intercepted missiles and keeps missiles that found no target", () => {
    expect(missileSurvives({ attacked: false, intercepted: true }, false)).toBe(false);
    expect(missileSurvives({ attacked: false, intercepted: false }, false)).toBe(true);
  });
});
