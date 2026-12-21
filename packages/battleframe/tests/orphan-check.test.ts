import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOrphanConversionUpdate,
  convertOrphanToGeneric,
  extractPackageId,
  findOrphanedActors,
  offerOrphanConversion,
  registerOrphanCheck,
  warnAboutOrphans,
  type ActorLike,
  type ModuleLike,
} from "../src/rulesets/orphan-check";
import {
  CORE_SCHEMA_VERSION,
  getSchemaVersion,
  setSchemaVersion,
  stampCoreSchemaVersionOnCreate,
} from "../src/documents/actor";

function actor(overrides: Partial<ActorLike> = {}): ActorLike {
  return {
    id: "actor-1",
    name: "Test Actor",
    type: "generic",
    system: {},
    ...overrides,
  };
}

function module(overrides: Partial<ModuleLike> = {}): ModuleLike {
  return {
    id: "some-module",
    active: true,
    ...overrides,
  };
}

describe("extractPackageId", () => {
  it("extracts the module id from a namespaced type", () => {
    expect(extractPackageId("my-ruleset.trooper")).toBe("my-ruleset");
  });

  it("returns null for un-namespaced core types", () => {
    expect(extractPackageId("generic")).toBeNull();
  });

  it("returns null for a type starting with a dot", () => {
    expect(extractPackageId(".weird")).toBeNull();
  });

  it("returns null for a non-string type -- an Actor from a disabled module has none", () => {
    // Found live: disabling a ruleset module leaves its Actors failing validation
    // with `type === undefined`. The orphan check runs over exactly those, so it
    // must not crash on `undefined.indexOf`.
    expect(extractPackageId(undefined as unknown as string)).toBeNull();
    expect(extractPackageId(null as unknown as string)).toBeNull();
  });
});

describe("findOrphanedActors", () => {
  it("finds no orphans when every actor's module is active", () => {
    const actors = [
      actor({ id: "a1", type: "ruleset-a.trooper" }),
      actor({ id: "a2", type: "generic" }),
    ];
    const modules = [module({ id: "ruleset-a", active: true })];

    expect(findOrphanedActors(actors, modules)).toEqual([]);
  });

  it("finds exactly one orphan when its module is disabled", () => {
    const actors = [
      actor({ id: "a1", type: "ruleset-a.trooper" }),
      actor({ id: "a2", type: "generic" }),
    ];
    const modules = [module({ id: "ruleset-a", active: false })];

    const orphans = findOrphanedActors(actors, modules);

    expect(orphans).toHaveLength(1);
    expect(orphans[0]).toMatchObject({
      packageId: "ruleset-a",
      type: "ruleset-a.trooper",
    });
    expect(orphans[0].actor.id).toBe("a1");
  });

  it("finds orphans from two different disabled modules", () => {
    const actors = [
      actor({ id: "a1", type: "ruleset-a.trooper" }),
      actor({ id: "a2", type: "ruleset-b.squad" }),
      actor({ id: "a3", type: "ruleset-c.unit" }),
    ];
    const modules = [
      module({ id: "ruleset-a", active: false }),
      module({ id: "ruleset-b", active: false }),
      module({ id: "ruleset-c", active: true }),
    ];

    const orphans = findOrphanedActors(actors, modules);

    expect(orphans).toHaveLength(2);
    const packageIds = orphans.map((o) => o.packageId).sort();
    expect(packageIds).toEqual(["ruleset-a", "ruleset-b"]);
  });

  it("treats a module absent from the modules collection as disabled", () => {
    const actors = [actor({ id: "a1", type: "uninstalled-ruleset.trooper" })];

    const orphans = findOrphanedActors(actors, []);

    expect(orphans).toHaveLength(1);
    expect(orphans[0].packageId).toBe("uninstalled-ruleset");
  });
});

describe("warnAboutOrphans", () => {
  it("does not warn when there are no orphans", () => {
    const warn = vi.fn();
    warnAboutOrphans([], { warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once per disabled module, naming the module and the count", () => {
    const warn = vi.fn();
    const orphans = findOrphanedActors(
      [
        actor({ id: "a1", type: "ruleset-a.trooper" }),
        actor({ id: "a2", type: "ruleset-a.squad" }),
        actor({ id: "a3", type: "ruleset-b.unit" }),
      ],
      [
        module({ id: "ruleset-a", active: false }),
        module({ id: "ruleset-b", active: false }),
      ]
    );

    warnAboutOrphans(orphans, { warn });

    expect(warn).toHaveBeenCalledTimes(2);
    const messages = warn.mock.calls.map(([message]) => String(message));
    expect(messages.some((m) => m.includes("ruleset-a") && m.includes("2"))).toBe(true);
    expect(messages.some((m) => m.includes("ruleset-b") && m.includes("1"))).toBe(true);
  });
});

describe("buildOrphanConversionUpdate / convertOrphanToGeneric", () => {
  it("preserves the original system payload under flags.battleframe.orphanedFrom", () => {
    const originalSystem = { quality: 4, models: 5 };
    const orphans = findOrphanedActors(
      [actor({ id: "a1", type: "ruleset-a.trooper", system: originalSystem })],
      [module({ id: "ruleset-a", active: false })]
    );

    const update = buildOrphanConversionUpdate(orphans[0]);

    expect(update.type).toBe("generic");
    expect(update.flags).toEqual({
      battleframe: {
        schemaVersion: CORE_SCHEMA_VERSION,
        orphanedFrom: {
          packageId: "ruleset-a",
          type: "ruleset-a.trooper",
          system: originalSystem,
        },
      },
    });
  });

  it("never converts automatically -- only applies when explicitly invoked", async () => {
    const orphans = findOrphanedActors(
      [actor({ id: "a1", type: "ruleset-a.trooper" })],
      [module({ id: "ruleset-a", active: false })]
    );

    const update = vi.fn().mockResolvedValue(undefined);
    const doc = { ...orphans[0].actor, update };

    // findOrphanedActors / buildOrphanConversionUpdate alone must not call update.
    expect(update).not.toHaveBeenCalled();

    await convertOrphanToGeneric(doc, orphans[0]);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ type: "generic" })
    );
  });
});

describe("conversion count", () => {
  it("does not count an Actor that has no update method as converted", async () => {
    const orphans = findOrphanedActors(
      [actor({ id: "a1", type: "ruleset-a.trooper" })],
      [module({ id: "ruleset-a", active: false })]
    );
    expect(await convertOrphanToGeneric(orphans[0].actor as never, orphans[0])).toBe(false);
    const count = await offerOrphanConversion(orphans, { confirm: async () => true });
    expect(count).toBe(0);
  });
});

describe("offerOrphanConversion", () => {
  function orphanWithUpdate(id: string, type: string) {
    const update = vi.fn().mockResolvedValue(undefined);
    const orphans = findOrphanedActors(
      [{ ...actor({ id, type }), update } as ActorLike],
      [module({ id: type.split(".")[0], active: false })]
    );
    return { orphan: orphans[0], update };
  }

  it("converts a group only after the GM confirms", async () => {
    const { orphan, update } = orphanWithUpdate("a1", "ruleset-a.trooper");
    const confirm = vi.fn().mockResolvedValue(true);

    const converted = await offerOrphanConversion([orphan], { confirm });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(converted).toBe(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ type: "generic" }));
  });

  it("converts nothing when the GM declines", async () => {
    const { orphan, update } = orphanWithUpdate("a1", "ruleset-a.trooper");
    const confirm = vi.fn().mockResolvedValue(false);

    const converted = await offerOrphanConversion([orphan], { confirm });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(converted).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("asks once per disabled module, naming it, and converts only accepted groups", async () => {
    const a = orphanWithUpdate("a1", "ruleset-a.trooper");
    const b = orphanWithUpdate("b1", "ruleset-b.squad");

    const confirm = vi.fn(async (message: string) => message.includes("ruleset-a"));

    const converted = await offerOrphanConversion([a.orphan, b.orphan], { confirm });

    expect(confirm).toHaveBeenCalledTimes(2);
    expect(converted).toBe(1);
    expect(a.update).toHaveBeenCalledTimes(1);
    expect(b.update).not.toHaveBeenCalled();
  });

  it("degrades to converting nothing when no dialog API is available", async () => {
    const { orphan, update } = orphanWithUpdate("a1", "ruleset-a.trooper");

    const converted = await offerOrphanConversion([orphan], null);

    expect(converted).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps converting the rest of a group when one Actor's update rejects, and never rejects itself", async () => {
    // actor.update genuinely rejects in the wild -- a locked document, a
    // validation failure, or a lost permission all reject the promise. The orphan
    // check runs fire-and-forget from the `ready` hook (`void registerOrphanCheck()`),
    // so an un-caught rejection here becomes an UNHANDLED promise rejection AND
    // aborts the rest of the batch, leaving later orphans silently un-converted.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = vi.fn().mockRejectedValue(new Error("no permission"));
    const good = vi.fn().mockResolvedValue(undefined);
    const orphanA = findOrphanedActors(
      [{ ...actor({ id: "a1", type: "ruleset-a.trooper" }), update: failing } as ActorLike],
      [module({ id: "ruleset-a", active: false })]
    )[0];
    const orphanB = findOrphanedActors(
      [{ ...actor({ id: "a2", type: "ruleset-a.squad" }), update: good } as ActorLike],
      [module({ id: "ruleset-a", active: false })]
    )[0];
    const confirm = vi.fn().mockResolvedValue(true);

    // Must resolve (not reject) even though the first Actor's update throws.
    const converted = await offerOrphanConversion([orphanA, orphanB], { confirm });

    expect(converted).toBe(1); // only the successful conversion is counted
    expect(failing).toHaveBeenCalledTimes(1);
    expect(good).toHaveBeenCalledTimes(1); // the failure did not abort the batch
  });
});

describe("registerOrphanCheck GM gate", () => {
  afterEach(() => {
    delete (globalThis as unknown as { game?: unknown }).game;
    delete (globalThis as unknown as { ui?: unknown }).ui;
  });

  function installWorld(isGM: boolean) {
    const warn = vi.fn();
    (globalThis as unknown as { ui?: unknown }).ui = { notifications: { warn } };
    (globalThis as unknown as { game?: unknown }).game = {
      user: { isGM },
      actors: { contents: [actor({ id: "a1", type: "ruleset-a.trooper" })] },
      modules: [module({ id: "ruleset-a", active: false })],
    };
    return warn;
  }

  it("warns the GM when an orphan exists", async () => {
    const warn = installWorld(true);

    await registerOrphanCheck();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("ruleset-a");
  });

  it("never warns a player about an orphan", async () => {
    const warn = installWorld(false);

    await registerOrphanCheck();

    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn a GM when there are no orphans", async () => {
    const warn = vi.fn();
    (globalThis as unknown as { ui?: unknown }).ui = { notifications: { warn } };
    (globalThis as unknown as { game?: unknown }).game = {
      user: { isGM: true },
      actors: { contents: [actor({ id: "a1", type: "generic" })] },
      modules: [module({ id: "ruleset-a", active: true })],
    };

    await registerOrphanCheck();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("stampCoreSchemaVersionOnCreate", () => {
  it("stamps core's version on a generic Actor via updateSource", () => {
    const updateSource = vi.fn();
    const doc = { type: "generic", updateSource };

    expect(stampCoreSchemaVersionOnCreate(doc)).toBe(true);
    expect(updateSource).toHaveBeenCalledWith({
      "flags.battleframe.schemaVersion": CORE_SCHEMA_VERSION,
    });
  });

  it("never stamps a ruleset's Actor -- core does not stamp on its behalf", () => {
    const updateSource = vi.fn();
    const doc = { type: "ruleset-a.trooper", updateSource };

    expect(stampCoreSchemaVersionOnCreate(doc)).toBe(false);
    expect(updateSource).not.toHaveBeenCalled();
  });

  it("leaves an already-stamped document alone", () => {
    const updateSource = vi.fn();
    const doc = {
      type: "generic",
      updateSource,
      flags: { battleframe: { schemaVersion: 0 } },
    };

    expect(stampCoreSchemaVersionOnCreate(doc)).toBe(false);
    expect(updateSource).not.toHaveBeenCalled();
    expect(getSchemaVersion(doc)).toBe(0);
  });

  it("falls back to flags when updateSource is unavailable", () => {
    const doc: { type: string; flags?: Record<string, Record<string, unknown> | undefined> } = {
      type: "generic",
    };

    expect(stampCoreSchemaVersionOnCreate(doc)).toBe(true);
    expect(getSchemaVersion(doc)).toBe(CORE_SCHEMA_VERSION);
  });
});

describe("getSchemaVersion / setSchemaVersion", () => {
  it("treats a document with no flag as unversioned", () => {
    const doc = { flags: {} };
    expect(getSchemaVersion(doc)).toBeNull();
  });

  it("reads a stamped version via getFlag", () => {
    const doc = {
      getFlag: (scope: string, key: string) =>
        scope === "battleframe" && key === "schemaVersion" ? 3 : undefined,
    };
    expect(getSchemaVersion(doc)).toBe(3);
  });

  it("stamps a version via setFlag when available", async () => {
    const setFlag = vi.fn().mockResolvedValue(undefined);
    const doc = { setFlag };

    await setSchemaVersion(doc, 2);

    expect(setFlag).toHaveBeenCalledWith("battleframe", "schemaVersion", 2);
  });

  it("stamps a version directly on flags when setFlag is unavailable", async () => {
    const doc: { flags?: Record<string, Record<string, unknown> | undefined> } = {};

    await setSchemaVersion(doc, 5);

    expect(getSchemaVersion(doc)).toBe(5);
  });
});

describe("registerOrphanCheck finds actors Foundry could not validate", () => {
  // An actor whose module is disabled fails validation, so it is never in
  // `game.actors.contents`. Foundry keeps it as an id in `invalidDocumentIds` (a
  // Set of ids) and hands out the document through `getInvalid(id)`. The check
  // read the Set's values as documents, so every orphan was skipped.
  it("warns the GM about an orphan known only by its invalid id", async () => {
    const orphan = actor({ id: "x1", type: "ruleset-a.trooper" });
    const warn = vi.fn();
    vi.stubGlobal("game", {
      user: { isGM: true },
      actors: {
        contents: [],
        invalidDocumentIds: new Set(["x1"]),
        getInvalid: (id: string) => (id === "x1" ? orphan : undefined),
        [Symbol.iterator]: function* () {}
      },
      modules: [module({ id: "ruleset-a", active: false })]
    });
    vi.stubGlobal("ui", { notifications: { warn, error: vi.fn(), info: vi.fn() } });
    vi.stubGlobal("foundry", undefined);

    await registerOrphanCheck();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ruleset-a"));
  });
});
