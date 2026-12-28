import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkTargetingAction, launchFightersAction, recoverFightersAction } from "../src/ui/round-control";
import { withRules } from "./helpers/world";

/** Targeting preview and fighter launch/recover handlers. Mocked Foundry only. */
let restoreRules: () => void;
beforeEach(() => {
  restoreRules = withRules();
});
afterEach(() => {
  restoreRules();
  vi.unstubAllGlobals();
});

function token(id: string, type: string, system: Record<string, any>, disposition = 1) {
  const flags: Record<string, any> = {};
  const del = vi.fn(async () => undefined);
  return {
    id,
    name: id,
    w: 50,
    flags,
    del,
    actor: {
      type,
      system,
      delete: vi.fn(async () => undefined),
      getFlag: (_m: string, k: string) => flags[k],
      setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v)
    },
    document: { x: 0, y: 0, disposition, delete: del, parent: { grid: { size: 50, distance: 1 }, createEmbeddedDocuments: vi.fn(async () => undefined) } }
  };
}

function world(opts: { isGM?: boolean; placeables?: any[]; controlled?: any[]; target?: any; distance?: number; created?: any }) {
  const notifications = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const create = vi.fn(async () => undefined);
  vi.stubGlobal("game", {
    ...(globalThis as any).game,
    user: { id: "u1", isGM: opts.isGM ?? true, targets: { first: () => opts.target } },
    battleframe: {
      dice: { rollPool: vi.fn(async () => [1]) },
      measure: { between: () => ({ distance: opts.distance ?? 8 }) },
      facing: { bearingOf: () => 0 }
    }
  });
  vi.stubGlobal("canvas", { tokens: { placeables: opts.placeables ?? [], controlled: opts.controlled ?? [] }, scene: { grid: { size: 50, distance: 1 } } });
  vi.stubGlobal("ChatMessage", { create });
  vi.stubGlobal("ui", { notifications });
  vi.stubGlobal("Actor", { create: vi.fn(async () => opts.created) });
  return { notifications, create };
}

const SHIP = "battleframe-full-thrust.ship";
const GROUP = "battleframe-full-thrust.fighter-group";

describe("checkTargetingAction", () => {
  it("posts a card whispered to the acting user and changes nothing", async () => {
    const a = token("a1", SHIP, { weapons: [{ kind: "beam", arcs: ["F"], destroyed: false, class: 1 }] });
    const b = token("b1", SHIP, {}, -1);
    const w = world({ controlled: [a], target: b });
    await checkTargetingAction();
    expect(w.create).toHaveBeenCalledTimes(1);
    expect((w.create.mock.calls[0] as any)[0].whisper).toEqual(["u1"]);
  });

  it("warns and posts nothing with no target", async () => {
    const a = token("a1", SHIP, { weapons: [] });
    const w = world({ controlled: [a], target: undefined });
    await checkTargetingAction();
    expect(w.create).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });
});

describe("launchFightersAction", () => {
  it("refuses a non-GM", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    const w = world({ isGM: false, controlled: [carrier] });
    await launchFightersAction();
    expect(carrier.flags.launchedGroups).toBeUndefined();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses a ship with no bays", async () => {
    const carrier = token("c1", SHIP, { bays: 0 });
    const w = world({ controlled: [carrier] });
    await launchFightersAction();
    expect(carrier.flags.launchedGroups).toBeUndefined();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("launches nothing when every bay is already out", async () => {
    const carrier = token("c1", SHIP, { bays: 1 });
    carrier.flags.launchedGroups = 1;
    const w = world({ controlled: [carrier] });
    await launchFightersAction();
    expect(carrier.flags.launchedGroups).toBe(1);
    expect(w.notifications.info).toHaveBeenCalled();
  });

  it("does not count a bay when the fighter actor could not be created", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    const w = world({ controlled: [carrier], created: undefined });
    await launchFightersAction();
    expect(carrier.flags.launchedGroups).toBeUndefined();
    expect(w.notifications.error).toHaveBeenCalled();
  });

  it("launches a group token and counts the bay", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    const created = { getTokenDocument: vi.fn(async () => ({ toObject: () => ({ name: "wing" }) })) };
    world({ controlled: [carrier], created });
    await launchFightersAction();
    expect(created.getTokenDocument).toHaveBeenCalledWith(expect.objectContaining({ actorLink: true, disposition: 1 }));
    expect(carrier.document.parent.createEmbeddedDocuments).toHaveBeenCalledWith("Token", [{ name: "wing" }]);
    expect(carrier.flags.launchedGroups).toBe(1);
  });
});

describe("recoverFightersAction", () => {
  it("recovers a friendly group within reach, deletes it and frees the bay", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    carrier.flags.launchedGroups = 1;
    const group = token("g1", GROUP, { fighterType: "standard" });
    const w = world({ placeables: [carrier, group], controlled: [carrier], distance: 1 });
    await recoverFightersAction();
    expect(group.del).toHaveBeenCalled();
    expect(group.actor.delete).toHaveBeenCalled();
    expect(carrier.flags.launchedGroups).toBe(0);
    expect(carrier.flags.recoveredThisTurn).toBe(1);
    expect(w.notifications.info).toHaveBeenCalled();
  });

  it("leaves everything alone when no friendly group is within reach", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    carrier.flags.launchedGroups = 1;
    const far = token("g1", GROUP, { fighterType: "standard" });
    const w = world({ placeables: [carrier, far], controlled: [carrier], distance: 9999 });
    await recoverFightersAction();
    expect(far.del).not.toHaveBeenCalled();
    expect(carrier.flags.launchedGroups).toBe(1);
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("ignores an enemy group", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    carrier.flags.launchedGroups = 1;
    const enemy = token("g1", GROUP, { fighterType: "standard" }, -1);
    world({ placeables: [carrier, enemy], controlled: [carrier], distance: 1 });
    await recoverFightersAction();
    expect(enemy.del).not.toHaveBeenCalled();
    expect(carrier.flags.launchedGroups).toBe(1);
  });

  it("refuses when nothing is out (no group aboard to free)", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    const group = token("g1", GROUP, { fighterType: "standard" });
    const w = world({ placeables: [carrier, group], controlled: [carrier], distance: 1 });
    await recoverFightersAction();
    expect(group.del).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses a non-GM", async () => {
    const carrier = token("c1", SHIP, { bays: 2 });
    carrier.flags.launchedGroups = 1;
    const group = token("g1", GROUP, { fighterType: "standard" });
    world({ isGM: false, placeables: [carrier, group], controlled: [carrier], distance: 1 });
    await recoverFightersAction();
    expect(group.del).not.toHaveBeenCalled();
  });
});
