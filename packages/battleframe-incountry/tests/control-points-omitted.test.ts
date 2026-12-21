import { describe, expect, it } from "vitest";
import { controlPointsFor } from "../src/round/command";

const choice = { control: 1, initiative: 2, bonusOnLosingInitiative: 2 };

describe("controlPointsFor", () => {
  it("grants no bonus when wonInitiative is omitted", () => {
    expect(controlPointsFor(choice as any)).toBe(1);
  });
  it("grants the bonus on an explicit loss", () => {
    expect(controlPointsFor(choice as any, false)).toBe(3);
  });
  it("grants no bonus on a win", () => {
    expect(controlPointsFor(choice as any, true)).toBe(1);
  });
});
