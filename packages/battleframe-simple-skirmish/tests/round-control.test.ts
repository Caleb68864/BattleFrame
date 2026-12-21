import { describe, expect, it } from "vitest";
import { afterEach, vi } from "vitest";
import {
  activateSelectedControl,
  addSceneControl,
  beginRound,
  gatherUnitsFromCanvas,
  InitiativeUnresolvedError,
  legalAttackTypes,
  resolveActivation,
  rollInitiative,
  runRoundControl,
  advanceRoundCore,
  selectAttackTarget,
  sideFromDisposition,
  _resetActiveRoundForTests,
  type RoundControlUnit
} from "../src/ui/round-control";
import type { DiceApiLike } from "../src/combat/resolve";
import { MODULE_ID } from "../src/constants";

afterEach(() => {
  vi.unstubAllGlobals();
  _resetActiveRoundForTests();
});

const UNIT_TYPE = `${MODULE_ID}.unit`;

/** A canvas token double as the round-control glue reads it. */
function fakeToken(id: string, name: string, disposition: number, system: Record<string, unknown>, x = 0) {
  const actor = {
    id,
    name,
    type: UNIT_TYPE,
    system: { models: 3, move: 6, ...system },
    async update(data: Record<string, unknown>) {
      const next = data["system.models"];
      if (typeof next === "number") (actor.system as { models: number }).models = next;
    }
  };
  return { id, actor, document: { id, disposition }, center: { x, y: 0 }, scene: { grid: { size: 100, distance: 1, units: "in" } } };
}

/** An in-memory Combat document double: flags + combatants, the round's new home. */
function fakeCombat() {
  const flags: Record<string, Record<string, unknown>> = {};
  const combatants: { id: string; tokenId: string }[] = [];
  let n = 0;
  return {
    combatants,
    getFlag: (scope: string, key: string) => flags[scope]?.[key],
    async setFlag(scope: string, key: string, value: unknown) {
      (flags[scope] ??= {})[key] = value;
    },
    async unsetFlag(scope: string, key: string) {
      if (flags[scope]) delete flags[scope][key];
    },
    async createEmbeddedDocuments(_name: string, data: Record<string, unknown>[]) {
      const created = data.map((d) => ({ id: `c${n++}`, tokenId: d.tokenId as string }));
      combatants.push(...created);
      return created;
    },
    async startCombat() {
      /* no-op */
    }
  };
}

/** Stubs the smallest Foundry the glue needs: game/canvas/ui/Combat. */
function stubFoundry(options: {
  isGM?: boolean;
  placeables?: ReturnType<typeof fakeToken>[];
  controlled?: ReturnType<typeof fakeToken>[];
  targets?: ReturnType<typeof fakeToken>[];
  dice?: DiceApiLike;
}) {
  const notes: string[] = [];
  const record = (lvl: string) => (m: string) => { notes.push(`${lvl}:${m}`); };
  const combat = fakeCombat();
  // measure returns centre-to-centre = |dx| in scene units (100px = 1").
  const measure = {
    between(a: unknown, b: unknown, mode?: string) {
      if (mode !== "centre-to-centre") throw new Error("expected centre-to-centre");
      const ax = (a as { center: { x: number } }).center.x, bx = (b as { center: { x: number } }).center.x;
      return { distance: Math.abs(bx - ax) / 100 };
    }
  };
  vi.stubGlobal("game", {
    user: { isGM: options.isGM ?? true, targets: new Set(options.targets ?? []) },
    battleframe: { dice: options.dice ?? scriptedDice([6, 1, 6, 1, 6, 1]), measure },
    // format echoes its data, as Foundry's interpolation would put it in the string.
    i18n: { localize: (k: string) => k, format: (k: string, d?: Record<string, unknown>) => [k, ...Object.values(d ?? {})].join(" ") },
    combat,
    combats: { active: combat, contents: [combat] }
  });
  vi.stubGlobal("Combat", { create: async () => combat });
  vi.stubGlobal("canvas", {
    tokens: { placeables: options.placeables ?? [], controlled: options.controlled ?? [] },
    scene: { id: "scene1", grid: { size: 100, distance: 1, units: "in" } }
  });
  vi.stubGlobal("ui", { notifications: { info: record("info"), warn: record("warn"), error: record("error") } });
  return { notes, combat };
}

describe("the round-control glue against a stubbed Foundry", () => {
  it("gathers only Simple Skirmish unit tokens from the canvas", () => {
    const u = fakeToken("a1", "Blue", 1, {});
    const notAUnit = { id: "x", actor: { id: "x", type: "battleframe-greathelm.knight" }, document: {} };
    stubFoundry({ placeables: [u, notAUnit as never] });
    const units = gatherUnitsFromCanvas();
    expect(units.map((g) => g.id)).toEqual(["a1"]);
    expect(units[0].name).toBe("Blue");
    expect(units[0].playerId).toBe("friendly");
  });

  it("runRoundControl warns and starts no round for a non-GM", async () => {
    const { notes } = stubFoundry({ isGM: false, placeables: [fakeToken("a1", "Blue", 1, {})] });
    await runRoundControl();
    expect(notes.some((n) => n.startsWith("warn"))).toBe(true);
  });

  it("a combat the round creates is made active, so the next round finds it", async () => {
    // Created inactive, it was neither game.combat nor combats.active, so every
    // later round created another combat, and the engine's ready flags (kept on
    // combats.active) sat elsewhere.
    const blue = fakeToken("a1", "Blue", 1, {});
    const red = fakeToken("b1", "Red", -1, {}, 300);
    stubFoundry({ placeables: [blue, red] });
    const created = { ...fakeCombat(), activate: vi.fn(async () => undefined) };
    const create = vi.fn(async () => created);
    const g = (globalThis as any).game;
    g.combat = undefined;
    g.combats = { active: undefined, contents: [] };
    vi.stubGlobal("Combat", { create });

    await runRoundControl();

    expect(create).toHaveBeenCalledTimes(1);
    expect(created.activate).toHaveBeenCalledTimes(1);
  });

  it("the ready-driven advance reports its outcome instead of toasting it", async () => {
    // Delegated to a GM, a toast would reach only that GM; the engine shows the
    // returned outcome to every player.
    const { notes } = stubFoundry({ placeables: [] });
    const outcome = await advanceRoundCore();
    expect(outcome).toEqual({ message: "battleframe-simple-skirmish.controls.round.noUnits", level: "warn" });
    expect(notes).toEqual([]);
  });

  it("runRoundControl warns when the canvas holds no units", async () => {
    const { notes } = stubFoundry({ placeables: [] });
    await runRoundControl();
    expect(notes.some((n) => n.includes("noUnits"))).toBe(true);
  });

  it("activateSelectedControl warns when no round is in progress", async () => {
    const { notes } = stubFoundry({ placeables: [fakeToken("a1", "Blue", 1, {})] });
    await activateSelectedControl();
    expect(notes.some((n) => n.includes("noRound"))).toBe(true);
  });

  it("refuses to restart a round that is still in progress", async () => {
    const blue = fakeToken("a1", "Blue", 1, {}, 0);
    const red = fakeToken("b1", "Red", -1, {}, 300);
    const { notes } = stubFoundry({ placeables: [blue, red], dice: scriptedDice([6, 1]) });

    await runRoundControl(); // opens a round (2 units un-activated)
    notes.length = 0;
    await runRoundControl(); // clicking again must not silently start over

    expect(notes.some((n) => n.includes("inProgress"))).toBe(true);
    expect(notes.some((n) => n.includes("started"))).toBe(false);
  });

  it("persists the round state + combatants on the Combat document (not a module variable)", async () => {
    const blue = fakeToken("a1", "Blue", 1, {}, 0);
    const red = fakeToken("b1", "Red", -1, {}, 300);
    const { combat } = stubFoundry({ placeables: [blue, red], dice: scriptedDice([6, 1]) });

    await runRoundControl();

    const state = combat.getFlag("battleframe", "round") as { firstPlayerId: string } | undefined;
    expect(state?.firstPlayerId).toBe("friendly"); // Blue (disposition 1) won initiative
    expect(combat.combatants.length).toBe(2); // both units seated as Combatants
    expect(combat.getFlag("battleframe", "order")).toHaveLength(2); // tracker order flag
  });

  it("plays a full activation through the glue: run round, select, attack, name the units", async () => {
    const blue = fakeToken("a1", "Blue Spearmen", 1, { attackMelee: 4, models: 4 }, 0);
    const red = fakeToken("b1", "Red Skeletons", -1, { save: 5, models: 3 }, 300); // 3" away
    // Blue rolls initiative 6 vs Red 1 -> Blue first. Then 4 attack dice, 2 saves.
    const dice = scriptedDice([6, 1, /*attack*/ 4, 4, 2, 6, /*saves*/ 3, 6]);
    const { notes } = stubFoundry({ placeables: [blue, red], controlled: [blue], targets: [red], dice });

    await runRoundControl();
    expect(notes.some((n) => n.includes("started"))).toBe(true);

    await activateSelectedControl();
    // Attack resolved with unit NAMES, casualties applied to Red's models.
    expect(notes.some((n) => n.includes("Blue Spearmen") && n.includes("Red Skeletons"))).toBe(true);
    expect(red.actor.system.models).toBeLessThan(3);
  });
});

function scriptedDice(faces: readonly number[]): DiceApiLike {
  let i = 0;
  return { async roll() { return { total: faces[i++] ?? 1 }; } };
}

function unit(id: string, playerId: string, system: Record<string, unknown>): RoundControlUnit {
  const actor = {
    system: { models: 3, move: 6, ...system },
    async update(data: Record<string, unknown>) {
      const next = data["system.models"];
      if (typeof next === "number") (actor.system as { models: number }).models = next;
    }
  };
  return { id, playerId, token: { id }, actor };
}

describe("rollInitiative", () => {
  it("returns the higher roller as first, with zero re-rolls", async () => {
    const { firstPlayerId, rerolls } = await rollInitiative(["a", "b"], scriptedDice([5, 3]));
    expect(firstPlayerId).toBe("a");
    expect(rerolls).toBe(0);
  });

  it("re-rolls on a tie until it breaks", async () => {
    // a,b tie at 4, then a=6 b=2.
    const { firstPlayerId, rerolls } = await rollInitiative(["a", "b"], scriptedDice([4, 4, 6, 2]));
    expect(firstPlayerId).toBe("a");
    expect(rerolls).toBe(1);
  });

  it("throws when ties never break within the bound", async () => {
    await expect(rollInitiative(["a", "b"], scriptedDice([3, 3, 3, 3]), 1)).rejects.toThrow(
      InitiativeUnresolvedError
    );
  });
});

describe("beginRound", () => {
  it("rolls initiative and builds a round on the first player", async () => {
    const units = [unit("a1", "a", {}), unit("b1", "b", {})];
    const { round, firstPlayerId } = await beginRound({ units, dice: scriptedDice([6, 2]) });

    expect(firstPlayerId).toBe("a");
    expect(round.activePlayerId()).toBe("a");
  });
});

describe("legalAttackTypes -- has the stat AND the target is in range", () => {
  it("offers melee within Move, ranged/magic within 12", () => {
    const attacker = unit("a1", "a", { move: 6, attackMelee: 4, attackRanged: 3, attackMagic: null });

    expect(legalAttackTypes(attacker, 5)).toEqual(["melee", "ranged"]); // within charge and 12"
    expect(legalAttackTypes(attacker, 8)).toEqual(["ranged"]); // beyond a 6" charge, within 12"
    expect(legalAttackTypes(attacker, 20)).toEqual([]); // out of every range
  });

  it("never offers a type the unit has no stat for", () => {
    const attacker = unit("a1", "a", { attackMelee: null, attackRanged: 4, attackMagic: null });
    expect(legalAttackTypes(attacker, 1)).toEqual(["ranged"]);
  });
});

describe("resolveActivation", () => {
  it("resolves an attack, advances the turn, and does not end a round that is not over", async () => {
    const a1 = unit("a1", "a", { attackMelee: 4 });
    const b1 = unit("b1", "b", { save: 5 });
    const units = [a1, b1];
    const { round } = await beginRound({ units, dice: scriptedDice([6, 2]) }); // a first

    // a1 attacks b1: [4,4,2] -> 2 hits; saves [3,6] -> 1 casualty.
    const result = await resolveActivation({
      round,
      attacker: a1,
      target: b1,
      type: "melee",
      dice: scriptedDice([4, 4, 2, 3, 6]),
      units
    });

    expect(result.roundComplete).toBe(false);
    expect(b1.actor.system.models).toBe(2);
    expect(round.activePlayerId()).toBe("b"); // turn advanced
  });

  it("reads the deathmatch victory when the last unit activates", async () => {
    const a1 = unit("a1", "a", { attackMelee: 2 });
    const b1 = unit("b1", "b", { save: null, models: 2 });
    const units = [a1, b1];
    const { round } = await beginRound({ units, dice: scriptedDice([6, 2]) }); // a first

    // a1 wipes b1 (no save, 3 hits on 2 models).
    const result = await resolveActivation({
      round,
      attacker: a1,
      target: b1,
      type: "melee",
      dice: scriptedDice([2, 5, 6]),
      units
    });

    // b1 destroyed -> b has nothing to activate -> round complete -> a wins.
    expect(result.roundComplete).toBe(true);
    expect(result.victory).toEqual({ result: "winner", playerId: "a" });
  });

  it("refuses to activate a unit out of turn", async () => {
    const a1 = unit("a1", "a", {});
    const b1 = unit("b1", "b", {});
    const units = [a1, b1];
    const { round } = await beginRound({ units, dice: scriptedDice([6, 2]) }); // a first

    await expect(
      resolveActivation({ round, attacker: b1, target: null, type: null, dice: scriptedDice([]), units })
    ).rejects.toThrow(/turn to activate/);
  });
});

describe("selectAttackTarget -- never yourself or a friend; prefer the explicit enemy, else the nearest", () => {
  const enemyDist = (distances: Record<string, number>) => ({
    between(_a: unknown, b: unknown, mode?: string) {
      if (mode !== "centre-to-centre") throw new Error("range must be centre-to-centre");
      return { distance: distances[(b as { id: string }).id] };
    }
  });

  it("uses an explicit enemy target", () => {
    const a1 = unit("a1", "a", {}), b1 = unit("b1", "b", {});
    expect(selectAttackTarget(a1, [b1], [a1, b1], enemyDist({ b1: 5 }))?.id).toBe("b1");
  });

  it("never targets the attacker itself, even if it is the explicit target", () => {
    const a1 = unit("a1", "a", {}), b1 = unit("b1", "b", {});
    // a1 explicitly targeted (a stale self-target, the live bug) -> falls through to the enemy.
    expect(selectAttackTarget(a1, [a1], [a1, b1], enemyDist({ b1: 9 }))?.id).toBe("b1");
  });

  it("never targets a friendly unit", () => {
    const a1 = unit("a1", "a", {}), a2 = unit("a2", "a", {}), b1 = unit("b1", "b", {});
    expect(selectAttackTarget(a1, [a2], [a1, a2, b1], enemyDist({ b1: 3 }))?.id).toBe("b1");
  });

  it("skips a destroyed enemy and finds a living one", () => {
    const a1 = unit("a1", "a", {}), b1 = unit("b1", "b", { models: 0 }), b2 = unit("b2", "b", {});
    expect(selectAttackTarget(a1, [b1], [a1, b1, b2], enemyDist({ b1: 1, b2: 7 }))?.id).toBe("b2");
  });

  it("falls to the nearest enemy when no explicit target is set", () => {
    const a1 = unit("a1", "a", {}), b1 = unit("b1", "b", {}), b2 = unit("b2", "b", {});
    expect(selectAttackTarget(a1, [], [a1, b1, b2], enemyDist({ b1: 8, b2: 4 }))?.id).toBe("b2");
  });

  it("returns null when there is no living enemy", () => {
    const a1 = unit("a1", "a", {}), b1 = unit("b1", "b", { models: 0 });
    expect(selectAttackTarget(a1, [b1], [a1, b1], enemyDist({ b1: 2 }))).toBeNull();
  });
});

describe("a multi-round game plays to a decisive victory", () => {
  it("continues after an indecisive round, then wins once a side is wiped", async () => {
    const blue = unit("a1", "a", { models: 2, attackMelee: 4, save: 5 });
    const red = unit("b1", "b", { models: 2, attackMelee: 5, save: 6 });
    const units = [blue, red];
    const initFriendlyFirst = () => scriptedDice([6, 1]); // friendly rolls 6, hostile 1

    // --- Round 1: both sides trade, neither is wiped ---
    const r1 = await beginRound({ units, dice: initFriendlyFirst() });
    expect(r1.firstPlayerId).toBe("a");

    // Blue: 2 melee dice [4,4] -> 2 hits; Red save [3,6] -> 1 casualty (Red 2->1).
    let step = await resolveActivation({
      round: r1.round, attacker: blue, target: red, type: "melee",
      dice: scriptedDice([4, 4, 3, 6]), units
    });
    expect(step.roundComplete).toBe(false);
    expect(red.actor.system.models).toBe(1);

    // Red (now 1 model) attacks Blue and misses: 1 die [1], needs 5+.
    step = await resolveActivation({
      round: r1.round, attacker: red, target: blue, type: "melee",
      dice: scriptedDice([1]), units
    });
    expect(step.roundComplete).toBe(true);
    expect(step.victory).toEqual({ result: "continue" });
    expect(blue.actor.system.models).toBe(2);

    // --- Round 2: Blue wipes Red's last model and wins ---
    const r2 = await beginRound({ units, dice: initFriendlyFirst() });
    const finish = await resolveActivation({
      round: r2.round, attacker: blue, target: red, type: "melee",
      dice: scriptedDice([4, 4, 3]), units // 2 hits; Red's last model saves on [3] < 6 -> casualty
    });

    expect(red.actor.system.models).toBe(0);
    expect(finish.roundComplete).toBe(true);
    expect(finish.victory).toEqual({ result: "winner", playerId: "a" });
  });
});

describe("sideFromDisposition", () => {
  it("splits the two sides on Foundry's own hostile/friendly disposition", () => {
    expect(sideFromDisposition(-1)).toBe("hostile");
    expect(sideFromDisposition(1)).toBe("friendly");
    expect(sideFromDisposition(undefined)).toBe("friendly");
  });
});

describe("addSceneControl -- both payload shapes, ready + run + activate tools", () => {
  it("appends a control with the ready + run + activate tools to an array payload", () => {
    vi.stubGlobal("game", { user: { isGM: true } });
    const controls: Array<{ name: string; tools: Array<{ name: string }>; visible: boolean }> = [];

    addSceneControl(controls);

    expect(controls).toHaveLength(1);
    expect(controls[0].visible).toBe(true);
    expect(controls[0].tools.map((t) => t.name)).toEqual([
      "simple-skirmish-ready",
      "simple-skirmish-run-round",
      "simple-skirmish-activate"
    ]);
  });

  it("keys the control and its tools into a record payload", () => {
    vi.stubGlobal("game", { user: { isGM: true } });
    const controls: Record<string, { tools?: Record<string, unknown>; visible?: boolean }> = {};

    addSceneControl(controls);

    expect(controls[MODULE_ID].tools).toHaveProperty("simple-skirmish-ready");
    expect(controls[MODULE_ID].tools).toHaveProperty("simple-skirmish-run-round");
    expect(controls[MODULE_ID].tools).toHaveProperty("simple-skirmish-activate");
  });

  it("exposes the player-driven Ready toggle to every player while gating the GM-only tools", () => {
    vi.stubGlobal("game", { user: { isGM: false } });
    const controls: Array<{
      name: string;
      visible: boolean;
      tools: Array<{ name: string; visible?: boolean; toggle?: boolean }>;
    }> = [];

    addSceneControl(controls);

    // The control is visible to a non-GM so the Ready toggle is reachable...
    expect(controls[0].visible).toBe(true);
    const byName = new Map(controls[0].tools.map((t) => [t.name, t]));
    const ready = byName.get("simple-skirmish-ready");
    expect(ready?.visible).toBe(true);
    expect(ready?.toggle).toBe(true);
    // ...but Run Round / Activate stay GM-only.
    expect(byName.get("simple-skirmish-run-round")?.visible).toBe(false);
    expect(byName.get("simple-skirmish-activate")?.visible).toBe(false);

    expect(() => addSceneControl(undefined)).not.toThrow();
  });

  it("reflects the engine's ready state in the Ready toggle's active flag", () => {
    vi.stubGlobal("game", {
      user: { isGM: false },
      battleframe: { advance: { isReady: () => true } }
    });
    const controls: Array<{ tools: Array<{ name: string; active?: boolean }> }> = [];

    addSceneControl(controls);

    const ready = controls[0].tools.find((t) => t.name === "simple-skirmish-ready");
    expect(ready?.active).toBe(true);
  });
});

describe("a finished battle", () => {
  it("Run Round refuses when one side has no models left", async () => {
    const blue = fakeToken("a1", "Blue", 1, {}, 0);
    const red = fakeToken("b1", "Red", -1, { models: 0 }, 300);
    const { notes, combat } = stubFoundry({ placeables: [blue, red], dice: scriptedDice([6, 1]) });
    const outcome = await advanceRoundCore();
    expect(outcome.level).toBe("warn");
    expect(outcome.message).toContain("battleOver");
    expect(combat.getFlag("battleframe", "round")).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it("a side with no models does not roll initiative in a new round", async () => {
    const rolls: unknown[] = [];
    const dice: DiceApiLike = { async roll(...args) { rolls.push(args); return { total: 4 }; } };
    const a1 = fakeToken("a1", "Blue", 1, {}, 0).actor;
    const units = [
      { id: "a1", playerId: "friendly", token: { id: "a1" }, actor: a1 },
      { id: "b1", playerId: "hostile", token: { id: "b1" }, actor: { system: { models: 0, move: 6 }, async update() {} } }
    ] as never[];
    const { firstPlayerId } = await beginRound({ units, dice });
    expect(rolls).toHaveLength(1);
    expect(firstPlayerId).toBe("friendly");
  });
});
