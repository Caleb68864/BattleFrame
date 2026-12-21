/**
 * The Full Thrust ship (SSD) Actor data model. Only the systems the rules
 * evidence are modelled -- the ship's mass, drives (thrust), the hull damage
 * track, armour, fire control, screens, point defence, its current cinematic
 * movement state (velocity + course), and a list of weapon mounts. Follows the
 * defensive-resolution pattern of the other rulesets so the class is
 * constructible in tests without a live Foundry.
 *
 * Sources: FT2 "Ship Record Sheet (SSD)", "Hull Boxes & Damage", "Fire Arcs".
 */

import { SHIP_ACTOR_TYPE, FIRE_ARCS, WEAPON_KINDS } from "../constants";
import { shipPointsFromSystem } from "../ship/design";
import { hullTrackForGrade } from "../ship/variable-hull";
import {
  type TypeDataModelBaseConstructor,
  resolveTypeDataModelBase,
  resolveFieldsNamespace,
  registerActorDataModel
} from "./foundry-data-model";
import { isRulesComplete, requireRules } from "../rules-profile";

function nonNegativeInt(initial: number): Record<string, unknown> {
  return { required: true, nullable: false, integer: true, min: 0, initial };
}

export function createShipDataClass(
  TypeDataModelBase: TypeDataModelBaseConstructor = resolveTypeDataModelBase()
): TypeDataModelBaseConstructor {
  class ShipData extends (TypeDataModelBase as new (...args: any[]) => any) {
    static defineSchema(): Record<string, unknown> {
      const f = resolveFieldsNamespace();
      const { NumberField, StringField, BooleanField, SchemaField, ArrayField } = f;

      const schema: Record<string, unknown> = {};
      if (!NumberField) {
        return schema;
      }

      schema.mass = new NumberField({ required: true, nullable: false, integer: true, min: 1, initial: 30 });
      schema.thrust = new NumberField({
        required: true, nullable: false, integer: true, min: 0, max: requireRules().maxThrust, initial: 4
      });
      // Whether the ship carries an FTL drive (affects its Points value).
      schema.ftl = new BooleanField({ required: true, initial: true });
      // Drive damage: N = full thrust, N = half (first hit), N = dead (second).
      schema.driveHits = new NumberField({ required: true, nullable: false, integer: true, min: 0, max: 2, initial: 0 });

      // The hull damage track: total boxes, boxes crossed off, and the number of
      // threshold rows the track is divided into.
      // Fleet Book variable hull: the chosen grade, or blank for the fixed FT2 rule.
      schema.hullGrade = new StringField({ required: true, blank: true, initial: "" });
      schema.hull = new SchemaField({
        boxes: new NumberField({ required: true, nullable: false, integer: true, min: 1, initial: 15 }),
        damage: new NumberField(nonNegativeInt(0)),
        rows: new NumberField({ required: true, nullable: false, integer: true, min: 1, initial: 3 })
      });

      // Armour boxes absorb damage before the hull; no threshold at the armour row.
      schema.armour = new SchemaField({
        boxes: new NumberField(nonNegativeInt(0)),
        damage: new NumberField(nonNegativeInt(0))
      });

      // Each of these is a DESIGN count; the matching `…Lost` counter tracks how
      // many were knocked out (remaining = design − lost). Repairable.
      schema.fcs = new NumberField(nonNegativeInt(1));
      schema.fcsLost = new NumberField(nonNegativeInt(0));
      schema.screens = new NumberField({
        required: true, nullable: false, integer: true, min: 0, max: requireRules().maxScreenLevel, initial: 0
      });
      schema.screensLost = new NumberField(nonNegativeInt(0));
      schema.pds = new NumberField(nonNegativeInt(0));
      schema.pdsLost = new NumberField(nonNegativeInt(0));
      schema.damageControl = new NumberField(nonNegativeInt(0));

      // Fighter bays: N = not a carrier; each bay holds one 6-fighter group. A
      // ship with 3+ bays counts as a "true carrier" (launches 2 groups/turn).
      schema.bays = new NumberField(nonNegativeInt(0));

      // Cinematic movement state: current velocity (mu) and heading (course 1-12).
      schema.velocity = new NumberField(nonNegativeInt(0));
      schema.course = new NumberField({
        required: true, nullable: false, integer: true, min: 1, max: requireRules().courses, initial: 12
      });
      // Vector movement (optional mode): the persistent velocity vector (mu/turn,
      // screen space; may be negative). Distinct from the cinematic scalar velocity.
      schema.vx = new NumberField({ required: true, nullable: false, initial: 0 });
      schema.vy = new NumberField({ required: true, nullable: false, initial: 0 });

      schema.pointsValue = new NumberField(nonNegativeInt(0));

      schema.weapons = new ArrayField(
        new SchemaField({
          kind: new StringField({ required: true, blank: false, choices: [...WEAPON_KINDS], initial: "beam" }),
          // Beam class / battery number; null for weapons that do not use a class.
          weaponClass: new NumberField({ required: false, nullable: true, integer: true, min: 1, initial: null }),
          arcs: new ArrayField(new StringField({ choices: [...FIRE_ARCS] })),
          destroyed: new BooleanField({ required: true, initial: false }),
          // One-shot weapons (submunitions) flip this once fired.
          spent: new BooleanField({ required: true, initial: false })
        })
      );

      return schema;
    }

    /**
     * Derived read-only values for display. `hullTrack` is the "remaining/total"
     * hull string the hover panel shows (the panel renders a value verbatim, and
     * a static `max` can't track the box count, so we compute the label here).
     */
    prepareDerivedData(): void {
      const self = this as unknown as Record<string, any>;
      const boxes = self.hull?.boxes ?? 0;
      const damage = self.hull?.damage ?? 0;
      self.hullTrack = `${Math.max(0, boxes - damage)}/${boxes}`;

      // "remaining/design" SSD readouts for the sheet + hover, and usable thrust.
      const remaining = (design: number, lost: number): number => Math.max(0, design - lost);
      const hits = self.driveHits ?? 0;
      self.thrustNow = hits >= 2 ? 0 : hits === 1 ? Math.floor((self.thrust ?? 0) / 2) : self.thrust ?? 0;
      self.thrustTrack = `${self.thrustNow}/${self.thrust ?? 0}`;
      self.fcsTrack = `${remaining(self.fcs ?? 0, self.fcsLost ?? 0)}/${self.fcs ?? 0}`;
      self.pdsTrack = `${remaining(self.pds ?? 0, self.pdsLost ?? 0)}/${self.pds ?? 0}`;
      self.screensTrack = `${remaining(self.screens ?? 0, self.screensLost ?? 0)}/${self.screens ?? 0}`;

      // Points value derived from the ship's systems (FT2 Mass/Points estimate).
      // A world with no profile has no points to derive; the sheet must still open.
      // A hull grade the profile has no percentage for makes the estimate throw; the
      // sheet must still open, so that ship shows no points value.
      let pointsValue = 0;
      if (isRulesComplete()) {
        try {
          pointsValue = shipPointsFromSystem(self);
        } catch {
          pointsValue = 0;
        }
      }
      self.pointsValue = pointsValue;
    }

    /**
     * Choosing a Fleet Book hull grade (or clearing it) resizes the hull track the
     * way fleet import derives it; so does a mass change on a graded ship. A box
     * count typed in the same update wins, and damage is kept within the track.
     * Every value compares against the current one, because the sheet's form
     * submit sends unchanged fields too.
     */
    async _preUpdate(changes: Record<string, any>, options: unknown, user: unknown): Promise<boolean | void> {
      const allowed = await super._preUpdate?.(changes, options, user);
      if (allowed === false) return false;
      const self = this as unknown as { mass?: number; hullGrade?: string; hull?: { boxes?: number; damage?: number } };
      // Foundry normally hands this an expanded diff; flattened keys are handled too.
      const read = (path: string): unknown => {
        const flat = changes[`system.${path}`];
        if (flat !== undefined) return flat;
        return path.split(".").reduce<any>((node, key) => node?.[key], changes.system);
      };
      const grade = read("hullGrade");
      const mass = read("mass");
      const gradeChanged = typeof grade === "string" && grade !== (self.hullGrade ?? "");
      const massChanged = typeof mass === "number" && mass !== self.mass;
      const effectiveGrade = typeof grade === "string" ? grade : self.hullGrade ?? "";
      if (!gradeChanged && !(massChanged && effectiveGrade)) return;
      const typedBoxes = read("hull.boxes");
      if (typeof typedBoxes === "number" && typedBoxes !== self.hull?.boxes) return;

      const track = hullTrackForGrade(typeof mass === "number" ? mass : self.mass ?? 0, effectiveGrade);
      const damage = Math.min(Number(read("hull.damage") ?? self.hull?.damage ?? 0), track.boxes);
      if (Object.keys(changes).some((key) => key.startsWith("system."))) {
        changes["system.hull.boxes"] = track.boxes;
        changes["system.hull.rows"] = track.rows;
        changes["system.hull.damage"] = damage;
      } else {
        changes.system ??= {};
        changes.system.hull = { ...(changes.system.hull ?? {}), ...track, damage };
      }
    }
  }

  return ShipData as unknown as TypeDataModelBaseConstructor;
}

/**
 * Registers `battleframe-full-thrust.ship` as an Actor data model at `init`, per
 * Foundry v14's `CONFIG.Actor.dataModels` path. Namespaced by module id.
 */
export function registerShipDataModel(): void {
  registerActorDataModel(SHIP_ACTOR_TYPE, createShipDataClass);
}
