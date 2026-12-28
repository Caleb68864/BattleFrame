import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoundsApi } from "../../battleframe/src/rounds/activation";
import {
  beginFirePhaseAction,
  chargeWaveGunAction,
  damageControlAction,
  fighterMoveAction,
  fireNovaCannonAction,
  fireWaveGunAction,
  importFleetAction,
  newBattleAction,
  splitFireAction
} from "../src/ui/round-control";
import { fighterMaxMove } from "../src/movement/fighter-move";
import { withRules } from "./helpers/world";

/** Split fire, spinal weapons, fighter move, new battle, damage control, fleet import. Mocked Foundry only. */
let restoreRules: () => void;
beforeEach(() => {
  restoreRules = withRules();
});
afterEach(() => {
  restoreRules();
  vi.unstubAllGlobals();
});

const SHIP = "battleframe-full-thrust.ship";
const GROUP = "battleframe-full-thrust.fighter-group";

function token(id: string, disposition: number, system: Record<string, any> = {}, type = SHIP) {
  const flags: Record<string, any> = {};
  const docUpdate = vi.fn(async () => undefined);
  const actor: any = {
    type,
    system,
    getFlag: (_m: string, k: string) => flags[k],
    setFlag: vi.fn(async (_m: string, k: string, v: unknown) => void (flags[k] = v)),
    unsetFlag: vi.fn(async (_m: string, k: string) => void delete flags[k]),
    update: vi.fn(async () => undefined),
    toggleStatusEffect: vi.fn(async () => undefined)
  };
  return { id, name: id, flags, actor, w: 50, h: 50, center: { x: 25, y: 25 }, document: { x: 0, y: 0, disposition, update: docUpdate, parent: { grid: { size: 50, distance: 1 } } } };
}

function world(opts: { isGM?: boolean; ships: any[]; controlled?: any[]; targets?: any[]; confirm?: () => Promise<unknown>; prompt?: () => Promise<unknown>; areas?: any; distance?: number }) {
  const flags: Record<string, any> = {};
  const queue: number[][] = [];
  const rollPool = vi.fn(async (count: number) => (queue.shift() ?? Array(count).fill(1)).slice(0, count));
  const scene = {
    grid: { size: 50, distance: 1 },
    getFlag: (_m: string, k: string) => flags[k],
    setFlag: async (_m: string, k: string, v: unknown) => void (flags[k] = v),
    unsetFlag: async (_m: string, k: string) => void delete flags[k]
  };
  const notifications = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const create = vi.fn(async () => undefined);
  const createDocuments = vi.fn(async () => undefined);
  const targets = opts.targets ?? [];
  vi.stubGlobal("CONFIG", { specialStatusEffects: { DEFEATED: "dead" } });
  vi.stubGlobal("game", {
    ...(globalThis as any).game,
    user: { id: "u1", isGM: opts.isGM ?? true, targets: { first: () => targets[0], [Symbol.iterator]: () => targets[Symbol.iterator]() } },
    battleframe: {
      dice: { rollPool },
      rounds: createRoundsApi(),
      measure: { between: () => ({ distance: opts.distance ?? 8 }) },
      facing: { bearingOf: () => 0 },
      areas: opts.areas
    },
    combats: { active: undefined }
  });
  vi.stubGlobal("canvas", { tokens: { placeables: opts.ships, controlled: opts.controlled ?? [] }, scene });
  vi.stubGlobal("ChatMessage", { create });
  vi.stubGlobal("ui", { notifications });
  vi.stubGlobal("Actor", { createDocuments });
  const dialog: any = {};
  if (opts.confirm) dialog.confirm = opts.confirm;
  if (opts.prompt) dialog.prompt = opts.prompt;
  vi.stubGlobal("foundry", { applications: { api: { DialogV2: dialog } } });
  return { flags, queue, rollPool, notifications, create, createDocuments };
}

/** Opens the fire phase with side "1" first. */
async function openFirePhase(w: ReturnType<typeof world>, controlled: any) {
  w.queue.push([6], [1]);
  await beginFirePhaseAction();
  expect(w.flags.firePhase.firstSideId).toBe("1");
  (globalThis as any).canvas.tokens.controlled = [controlled];
  w.queue.length = 0;
  w.rollPool.mockClear();
  w.create.mockClear();
}

const hullTarget = () => ({
  mass: 30,
  fcs: 1,
  hull: { boxes: 40, damage: 0, rows: 4 },
  armour: { boxes: 0, damage: 0 },
  screens: 0,
  pds: 0,
  weapons: []
});
const beamShip = () => ({ fcs: 2, weapons: [{ kind: "beam", weaponClass: 1, arcs: ["F"], destroyed: false }, { kind: "beam", weaponClass: 1, arcs: ["F"], destroyed: false }] });
const payload = (fn: any) => JSON.stringify((fn.mock.calls as any[]).map((c) => c[0]));

describe("splitFireAction", () => {
  it("refuses a non-GM", async () => {
    const a = token("a1", 1, beamShip());
    const b = token("b1", -1, hullTarget());
    const w = world({ isGM: false, ships: [a, b], controlled: [a], targets: [b] });
    await splitFireAction();
    expect(w.create).not.toHaveBeenCalled();
    expect(w.rollPool).not.toHaveBeenCalled();
  });

  it("refuses outside the fire phase", async () => {
    const a = token("a1", 1, beamShip());
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], controlled: [a], targets: [b] });
    await splitFireAction();
    expect(w.create).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("warns with no targets and rolls nothing", async () => {
    const a = token("a1", 1, beamShip());
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], controlled: [a], targets: [b] });
    await openFirePhase(w, a);
    (globalThis as any).game.user.targets = { first: () => undefined, [Symbol.iterator]: () => [][Symbol.iterator]() };
    await splitFireAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("refuses the side that is not up", async () => {
    const a = token("a1", 1, beamShip());
    const b = token("b1", -1, beamShip());
    const w = world({ ships: [a, b], targets: [a] });
    await openFirePhase(w, b);
    await splitFireAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.flags.firePhase.activatedIds).toEqual([]);
  });

  it("fires at two targets, posts a card and closes the activation", async () => {
    const a = token("a1", 1, beamShip());
    const b = token("b1", -1, hullTarget());
    const c = token("c1", -1, hullTarget());
    const w = world({ ships: [a, b, c], targets: [b, c] });
    await openFirePhase(w, a);
    await splitFireAction();
    expect(w.rollPool).toHaveBeenCalled();
    expect(w.create).toHaveBeenCalledTimes(2); // the split-fire report and the order announcement
    expect(w.flags.firePhase.activatedIds).toEqual(["a1"]);
  });
});

describe("fighterMoveAction", () => {
  it("refuses a controlled token that is not a fighter group", async () => {
    const ship = token("a1", 1, {});
    const b = token("b1", -1, {});
    const w = world({ ships: [ship, b], controlled: [ship], targets: [b] });
    await fighterMoveAction();
    expect(ship.document.update).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("moves the group toward the target, but never past its move allowance", async () => {
    const group = token("g1", 1, { fighterType: "standard" }, GROUP);
    const far = token("b1", -1, {});
    far.center = { x: 25 + 50 * 500, y: 25 }; // 500mu away: out of reach
    const w = world({ ships: [group, far], controlled: [group], targets: [far] });
    await fighterMoveAction();
    expect(group.document.update).toHaveBeenCalledTimes(1);
    const moved = (group.document.update.mock.calls as any[])[0][0] as { x: number; y: number };
    // The group's centre started at x=25px (0.5 mu at 50px per mu); it moved at most its allowance.
    const movedMu = moved.x / 50; // new centre = moved.x + half width, so the displacement is moved.x
    expect(movedMu).toBeGreaterThan(0);
    expect(movedMu).toBeLessThanOrEqual(fighterMaxMove("standard") + 1e-6);
    expect(w.notifications.info).toHaveBeenCalled();
  });

  it("warns and does nothing with no target", async () => {
    const group = token("g1", 1, { fighterType: "standard" }, GROUP);
    const w = world({ ships: [group], controlled: [group], targets: [] });
    await fighterMoveAction();
    expect(group.document.update).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });
});

describe("spinal weapons", () => {
  it("Nova Cannon refuses a non-GM even in the fire phase", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], targets: [b] });
    await openFirePhase(w, a);
    (globalThis as any).game.user.isGM = false;
    await fireNovaCannonAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(b.actor.update).not.toHaveBeenCalled();
  });

  it("Nova Cannon refuses outside the fire phase", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], controlled: [a], targets: [b] });
    await fireNovaCannonAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("Nova Cannon rolls its dice and deals the sum of the faces, ignoring screens", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, { ...hullTarget(), screens: 3 });
    const w = world({ ships: [a, b], targets: [b] });
    await openFirePhase(w, a);
    w.queue.push([3, 4, 2, 1, 1, 1]);
    await fireNovaCannonAction();
    expect(w.rollPool.mock.calls[0][0]).toBe(6); // turn-1 dice
    expect(payload(b.actor.update)).toContain('"system.hull.damage":12'); // 3+4+2+1+1+1
    expect(w.create).toHaveBeenCalledTimes(1);
  });

  it("Nova Cannon misses a target outside its template without rolling damage", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, hullTarget());
    const areas = { capsule: () => ({}), contains: () => false };
    const w = world({ ships: [a, b], targets: [b], areas });
    (globalThis as any).game.battleframe.facing.facingOf = () => 0;
    await openFirePhase(w, a);
    await fireNovaCannonAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(b.actor.update).not.toHaveBeenCalled();
    expect(w.create).toHaveBeenCalledTimes(1);
  });

  it("Charge Wave Gun accumulates the die into the charge flag", async () => {
    const a = token("a1", 1);
    const w = world({ ships: [a], controlled: [a] });
    w.queue.push([4]);
    await chargeWaveGunAction();
    expect(a.flags.waveGunCharge).toBe(4);
    w.queue.push([3]);
    await chargeWaveGunAction();
    expect(a.flags.waveGunCharge).toBe(7); // accumulates across turns
  });

  it("Charge Wave Gun refuses a non-GM", async () => {
    const a = token("a1", 1);
    world({ isGM: false, ships: [a], controlled: [a] });
    await chargeWaveGunAction();
    expect(a.flags.waveGunCharge).toBeUndefined();
  });

  it("Wave Gun will not fire uncharged", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], targets: [b] });
    await openFirePhase(w, a);
    a.flags.waveGunCharge = 2;
    await fireWaveGunAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(b.actor.update).not.toHaveBeenCalled();
    expect(a.flags.waveGunCharge).toBe(2);
  });

  it("a charged Wave Gun fires, damages the target and discharges", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], targets: [b] });
    await openFirePhase(w, a);
    a.flags.waveGunCharge = 6;
    w.queue.push([2, 2, 2, 2]);
    await fireWaveGunAction();
    expect(w.rollPool).toHaveBeenCalled();
    expect(b.actor.update).toHaveBeenCalled();
    expect(a.flags.waveGunCharge ?? 0).toBe(0);
  });

  it("a Wave Gun shot that misses the template still spends the charge", async () => {
    const a = token("a1", 1);
    const b = token("b1", -1, hullTarget());
    const w = world({ ships: [a, b], targets: [b], areas: { capsule: () => ({}), contains: () => false } });
    (globalThis as any).game.battleframe.facing.facingOf = () => 0;
    await openFirePhase(w, a);
    a.flags.waveGunCharge = 6;
    await fireWaveGunAction();
    expect(b.actor.update).not.toHaveBeenCalled();
    expect(a.flags.waveGunCharge ?? 0).toBe(0);
  });
});

describe("newBattleAction", () => {
  const damaged = () => ({
    hull: { boxes: 40, damage: 11, rows: 4 },
    armour: { boxes: 2, damage: 1 },
    driveHits: 1,
    fcsLost: 1,
    screensLost: 1,
    pdsLost: 1,
    weapons: [{ kind: "beam", arcs: ["F"], destroyed: true, spent: true }]
  });

  it("refuses a non-GM", async () => {
    const a = token("a1", 1, damaged());
    const w = world({ isGM: false, ships: [a], confirm: async () => true });
    await newBattleAction();
    expect(a.actor.update).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("a declined confirm resets nothing", async () => {
    const a = token("a1", 1, damaged());
    const w = world({ ships: [a], confirm: async () => false });
    w.flags.firePhase = { firstSideId: "1" };
    await newBattleAction();
    expect(a.actor.update).not.toHaveBeenCalled();
    expect(w.flags.firePhase).toBeDefined();
  });

  it("restores every ship, clears plots, the fire phase and missiles; skips non-ships", async () => {
    const a = token("a1", 1, damaged());
    const group = token("g1", 1, { size: 2 }, GROUP);
    const w = world({ ships: [a, group], confirm: async () => true });
    w.flags.firePhase = { firstSideId: "1" };
    w.flags.activeMissiles = [{ id: "m1" }];
    a.flags.plottedOrder = "+2";
    await newBattleAction();
    const sent = (a.actor.update.mock.calls as any[])[0][0];
    expect(sent["system.hull.damage"]).toBe(0);
    expect(sent["system.armour.damage"]).toBe(0);
    expect(sent["system.driveHits"]).toBe(0);
    expect(sent["system.weapons"][0]).toMatchObject({ destroyed: false, spent: false });
    expect(a.flags.plottedOrder).toBeUndefined();
    expect(group.actor.update).not.toHaveBeenCalled();
    expect(w.flags.firePhase).toBeUndefined();
    expect(w.flags.activeMissiles).toBeUndefined();
  });

  it("clears a Wave Gun charge and the per-turn flags left from the last battle", async () => {
    const a = token("a1", 1, damaged());
    a.flags.waveGunCharge = 6;
    a.flags.held = true;
    a.flags.thrustedThisTurn = true;
    a.flags.recoveredThisTurn = 1;
    world({ ships: [a], confirm: async () => true });
    await newBattleAction();
    expect(a.flags.waveGunCharge).toBeUndefined();
    expect(a.flags.held).toBeUndefined();
    expect(a.flags.thrustedThisTurn).toBeUndefined();
    expect(a.flags.recoveredThisTurn).toBeUndefined();
  });
});

describe("damageControlAction", () => {
  it("refuses a non-GM", async () => {
    const a = token("a1", 1, { damageControl: 2, fcs: 2, fcsLost: 1, weapons: [] });
    const w = world({ isGM: false, ships: [a] });
    await damageControlAction();
    expect(w.rollPool).not.toHaveBeenCalled();
    expect(a.actor.update).not.toHaveBeenCalled();
  });

  it("rolls one die per party and repairs a knocked-out system on a successful die", async () => {
    const a = token("a1", 1, { damageControl: 2, fcs: 2, fcsLost: 1, weapons: [] });
    const w = world({ ships: [a] });
    w.queue.push([6, 1]);
    await damageControlAction();
    expect(w.rollPool.mock.calls[0][0]).toBe(2);
    expect(payload(a.actor.update)).toContain('"system.fcsLost":0');
  });

  it("repairs nothing when no die succeeds", async () => {
    const a = token("a1", 1, { damageControl: 2, fcs: 2, fcsLost: 1, weapons: [] });
    const w = world({ ships: [a] });
    w.queue.push([1, 1]);
    await damageControlAction();
    expect(a.actor.update).not.toHaveBeenCalled();
  });

  it("skips ships with no parties, and only the repairing ship is updated", async () => {
    const a = token("a1", 1, { damageControl: 0, fcs: 2, fcsLost: 1, weapons: [] });
    const b = token("b1", 1, { damageControl: 1, fcs: 2, fcsLost: 1, weapons: [] });
    const w = world({ ships: [a, b] });
    w.queue.push([6]);
    await damageControlAction();
    expect(w.rollPool).toHaveBeenCalledTimes(1);
    expect(a.actor.update).not.toHaveBeenCalled();
    expect(b.actor.update).toHaveBeenCalled();
  });
});

describe("importFleetAction", () => {
  const fleet = JSON.stringify({ ships: [{ name: "Alpha", mass: 30 }, { name: "Beta", mass: 40 }] });

  it("creates the ships owned by the importing player", async () => {
    const w = world({ ships: [], prompt: async () => fleet });
    await importFleetAction();
    expect(w.createDocuments).toHaveBeenCalledTimes(1);
    const created = (w.createDocuments.mock.calls[0] as any[])[0] as any[];
    expect(created.map((s) => s.name)).toEqual(["Alpha", "Beta"]);
    expect(created[0].ownership).toEqual({ u1: 3 });
  });

  it("creates nothing when the dialog is cancelled or empty", async () => {
    const w = world({ ships: [], prompt: async () => null });
    await importFleetAction();
    expect(w.createDocuments).not.toHaveBeenCalled();
    expect(w.notifications.warn).not.toHaveBeenCalled(); // a cancel is silent, not "no ships imported"
  });

  it("creates nothing when the dialog is closed (rejects), and does not throw", async () => {
    const w = world({
      ships: [],
      prompt: async () => {
        throw new Error("dismissed");
      }
    });
    await expect(importFleetAction()).resolves.toBeUndefined();
    expect(w.createDocuments).not.toHaveBeenCalled();
  });

  it("warns and creates nothing for JSON with no usable ships", async () => {
    const w = world({ ships: [], prompt: async () => "not json" });
    await importFleetAction();
    expect(w.createDocuments).not.toHaveBeenCalled();
    expect(w.notifications.warn).toHaveBeenCalled();
  });

  it("says so when the player may not create actors", async () => {
    const w = world({ ships: [], prompt: async () => fleet });
    w.createDocuments.mockRejectedValueOnce(new Error("permission"));
    await importFleetAction();
    expect(w.notifications.error).toHaveBeenCalled();
  });
});
