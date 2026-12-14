import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerOwnershipWarning } from "../src/ui/ownership-warning";
import { withRules } from "./helpers/world";

describe("ownership warning HTML escaping", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = withRules();
  });

  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  it("escapes an imported actor name before putting it in dialog content", () => {
    const on = vi.fn();
    const prompt = vi.fn(async () => undefined);
    vi.stubGlobal("Hooks", { on });
    vi.stubGlobal("game", { users: [{ id: "a", isGM: false }, { id: "b", isGM: false }] });
    vi.stubGlobal("foundry", { applications: { api: { DialogV2: { prompt } } } });

    registerOwnershipWarning();
    const hook = on.mock.calls[0][1];
    hook(
      { type: "battleframe-full-thrust.ship", name: "<img src=x onerror=alert(1)>", ownership: { default: 2 } },
      { ownership: { default: 2 } }
    );

    const opts = (prompt.mock.calls[0] as unknown[])[0] as { content: string };
    expect(opts.content).toContain("&lt;img");
    expect(opts.content).not.toContain("<img");
  });
});
