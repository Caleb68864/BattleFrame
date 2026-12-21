import { describe, expect, it } from "vitest";
import {
  createActivationOrder,
  IllegalActivationError,
  restoreActivationOrder,
  type ActivationUnit
} from "../src/rounds/activation";

const unit = (id: string, sideId: string): ActivationUnit => ({ id, sideId });

describe("restoreActivationOrder when the saved first side has no units left", () => {
  const both = [unit("a1", "A"), unit("b1", "B"), unit("b2", "B")];

  it("falls back to the first remaining side instead of throwing", () => {
    const state = createActivationOrder({ units: both, firstSideId: "A" }).serialize();
    const onlyB = [unit("b1", "B"), unit("b2", "B")];
    const restored = restoreActivationOrder({ units: onlyB, state });
    expect(restored.activeSideId()).toBe("B");
    restored.activate("b1");
    expect(restored.serialize().firstSideId).toBe("B");
  });

  it("restarts the turn pointers from the new first side after a fallback (3 sides)", () => {
    const three = [unit("a1", "A"), unit("b1", "B"), unit("c1", "C")];
    const order = createActivationOrder({ units: three, firstSideId: "A" });
    order.activate("a1");
    const state = order.serialize(); // B is next
    const restored = restoreActivationOrder({ units: [unit("b1", "B"), unit("c1", "C")], state });
    expect(restored.activeSideId()).toBe("B");
  });

  it("still throws when creating an order with an unknown first side", () => {
    expect(() => createActivationOrder({ units: both, firstSideId: "Z" })).toThrow(IllegalActivationError);
  });

  it("clamps out-of-range or malformed saved pointers", () => {
    const state = {
      ...createActivationOrder({ units: both, firstSideId: "A" }).serialize(),
      priorityPointer: 9,
      mainPointer: -1
    };
    const restored = restoreActivationOrder({ units: both, state });
    expect(restored.activeSideId()).toBe("A");
    expect(restored.serialize().mainPointer).toBe(0);
    const nan = restoreActivationOrder({ units: both, state: { ...state, mainPointer: Number.NaN } });
    expect(nan.activeSideId()).toBe("A");
  });

  it("restores an empty round as complete", () => {
    const state = createActivationOrder({ units: both, firstSideId: "A" }).serialize();
    expect(restoreActivationOrder({ units: [], state }).isComplete()).toBe(true);
  });
});
