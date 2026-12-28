/**
 * The Full Thrust scene-control glue: the user's way into the turn loop. It adds
 * a "Full Thrust" scene control whose tools drive the two mechanical actions --
 * plot a ship's movement order, and fire a ship at a target -- reachable by
 * clicking, so the combat/movement code below survives tree-shaking (this
 * project's recurring "green tests, dead code" failure). Everything above the
 * Foundry glue is injectable and unit-tested; the glue at the bottom answers
 * Foundry's own hooks and reads the live `game.battleframe` services.
 *
 * Sources: FT2 "Sequence of Play" (fire phase), "Movement Orders".
 */

import {
  MODULE_ID,
  FIGHTER_GROUP_ACTOR_TYPE,
  SHIP_ACTOR_TYPE,
  PLOTTED_ORDER_FLAG,
  FIRE_PHASE_FLAG,
  HELD_FLAG,
  ACTIVE_MISSILES_FLAG,
  WAVE_GUN_CHARGE_FLAG,
  LAUNCHED_GROUPS_FLAG,
  RECOVERED_THIS_TURN_FLAG,
  THRUSTED_THIS_TURN_FLAG
} from "../constants";
import { sweepFighterEndurance, type EnduranceGroupActor, type EnduranceSweepResult } from "../combat/fighter-endurance";
import type { AftFireOption } from "../combat/aft-fire";
import { tr } from "../localize";
import {
  collectFireShips,
  canShipFire,
  shipSideOf,
  createFireOrder,
  restoreFireOrder,
  determineInitiative,
  firePhaseStatusLine,
  type ActivationOrderLike,
  type RoundsApiLike,
  type FireSessionState
} from "../round/fire-session";
import { fireShipAtTarget, type FireContext, type FireReport, type FiringShip } from "../combat/fire-ship";
import { fireShipSplit, type FireShipSplitReport } from "../combat/fire-ship-split";
import { advanceMissile, missileExpired, type ActiveMissile } from "../combat/missile-phase";
import { resolveMissileAttack, missileCanAttack, type MissileAttackReport, type MissileWarhead } from "../combat/missile";
import { drawMissiles, clearMissiles } from "./missile-overlay";
import { waveGunDiceAtRange, waveGunDamage, novaCannonDiceForTurn, novaCannonDamage, waveGunChargeAfterTurn, waveGunIsCharged, waveGunChargeAfterFiring } from "../combat/spinal";
import { canReachToAttack, fighterMaxMove } from "../movement/fighter-move";
import { bayCapacity, carrierCanRecover } from "../combat/carrier";
import { checkManoeuvres, parseVectorOrder, resolveTurn, velocityMagnitude } from "../movement/vector";
import { applyDamageAndThreshold } from "../combat/apply-damage";
import { fireFighterGroupAtTarget, type FighterFireReport } from "../combat/fire-fighters";
import { plotMovementPath, type MovementPath } from "../movement/path";
import { usableThrust } from "../ship/systems";
import { previewPointsPx } from "../movement/preview";
import { drawMovementPreview, clearMovementPreview } from "./preview-overlay";
import { novaTemplateSegments, templateCapsules, waveGunTemplateSegments, type TemplateSegment } from "../combat/spinal-template";
import { parseFleet } from "../data/fleet-import";
import { fireNeedleAtSystem, type NeedleReport } from "../combat/needle";
import { resolveSalvoAtTarget, type SalvoReport } from "../combat/salvo";
import { resolveDogfight, type DogfightReport } from "../combat/dogfight";
import { previewTargeting, type TargetingRow } from "../combat/targeting";
import { toggleArcPin, isArcPinned } from "./arc-overlay";
import { resolveDamageControl, damageControlRepairs } from "../combat/damage-control";
import { syncShipStatuses } from "../status";
import {
  nextPhaseAction,
  pendingShips,
  pendingActionLabels,
  type TurnPhase,
  type OwnedShipState,
  type PendingShip
} from "../round/turn-phase";
import type { SystemRef } from "../ship/systems";
import { requireRules } from "../rules-profile";

// --- Pure report formatting (unit-tested) -----------------------------------

/** Minimal HTML entity escape -- ship/token names are user-editable (XSS). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** i18n key prefix for the chat report cards. */
const REPORT = `${MODULE_ID}.report`;
/** Prefix of every dialog string's `lang/en.json` key. */
const DIALOG = `${MODULE_ID}.dialog`;

/**
 * Localizes a report string. When `game.i18n` is live it uses Foundry's
 * `format`/`localize` (with `{placeholder}` interpolation); when it is absent
 * (unit tests, early boot) it returns `fallback` -- which callers pass as the
 * already-interpolated current English, so the pure builders behave identically
 * without a running Foundry.
 */

export interface FireReportNames {
  attacker: string;
  target: string;
}

/** The shared middle+tail of a fire report: the damage line, threshold check, and
 * destruction notice. `target` is already HTML-escaped. */
function reportBodyLines(
  report: { distance?: number; totalDamage: number; thresholdsCrossed: number[]; systemsKnockedOut: number; destroyed: boolean },
  target: string
): string[] {
  const range =
    report.distance === undefined
      ? ""
      : tr(`${REPORT}.rangePrefix`, `Range ${Math.round(report.distance)}mu &middot; `, { n: Math.round(report.distance) });
  const lines = [
    `<p>${range}${tr(`${REPORT}.damage`, `<strong>${report.totalDamage}</strong> damage.`, { n: report.totalDamage })}</p>`
  ];
  if (report.thresholdsCrossed.length > 0) {
    lines.push(
      `<p>${tr(
        `${REPORT}.threshold`,
        `Threshold check (row ${report.thresholdsCrossed.join(", ")}): ` +
          `<strong>${report.systemsKnockedOut}</strong> system(s) knocked out.`,
        { rows: report.thresholdsCrossed.join(", "), n: report.systemsKnockedOut }
      )}</p>`
    );
  }
  if (report.destroyed) {
    lines.push(
      `<p class="ft-destroyed">${tr(`${REPORT}.destroyed`, `<strong>${target} destroyed.</strong>`, { name: target })}</p>`
    );
  }
  return lines;
}

/**
 * Wraps a report's heading + body lines in the outcome-card container. Delegates
 * to the engine's neutral `chat.card()` when the runtime services are present (so
 * all rulesets share one card shape + stylesheet), falling back to the engine
 * card's markup inline for the no-engine unit-test path -- the same live/fallback
 * split `tr()` uses for i18n. The `ft-fire-report` class rides along so Full
 * Thrust's own accent CSS still applies.
 */
function wrapReport(heading: string, bodyLines: string[]): string {
  const card = api()?.chat?.card;
  if (card) {
    return card({ title: heading, lines: bodyLines, cssClass: "ft-fire-report" });
  }
  return `<div class="battleframe-card ft-fire-report"><h3 class="battleframe-card__title">${heading}</h3>${bodyLines.join("")}</div>`;
}

/** Builds the chat-card HTML summarising one ship's fire at a target. */
export function buildFireReportHtml(report: FireReport, names: FireReportNames): string {
  const attacker = escapeHtml(names.attacker);
  const target = escapeHtml(names.target);
  return wrapReport(`${attacker} &rarr; ${target}`, reportBodyLines(report, target));
}

/** Builds the chat-card HTML summarising a fighter group's attack on a ship. */
export function buildFighterReportHtml(report: FighterFireReport, names: FireReportNames): string {
  const attacker = escapeHtml(names.attacker);
  const target = escapeHtml(names.target);

  const pdsLine =
    report.pdsKills > 0
      ? [
          `<p>${tr(`${REPORT}.pdsKills`, `Point defence shot down ${report.pdsKills} fighter(s).`, {
            n: report.pdsKills
          })}</p>`
        ]
      : [];

  if (!report.fired) {
    const reason = escapeHtml(report.reason ?? "unable");
    return wrapReport(`${attacker} &rarr; ${target}`, [
      ...pdsLine,
      `<p>${tr(`${REPORT}.noAttack`, `No attack (${reason}).`, { reason })}</p>`
    ]);
  }
  // Pilot quality and type change the dice, so the card says which applied.
  const traits = [report.pilotQuality, report.fighterType]
    .filter((trait): trait is string => !!trait && trait !== "standard")
    .map((trait) => escapeHtml(trait))
    .join(", ");
  const traitLine = traits ? [`<p>${tr(`${REPORT}.fighterTraits`, `Group: ${traits}.`, { traits })}</p>`] : [];
  return wrapReport(tr(`${REPORT}.fighterHeading`, `${attacker} (fighters) &rarr; ${target}`, { attacker, target }), [
    ...traitLine,
    ...pdsLine,
    ...reportBodyLines(report, target)
  ]);
}

/** Posts a report as a persistent chat card, attributed via Foundry's own speaker lookup. */
export async function postReportCard(data: Record<string, unknown>): Promise<void> {
  const chat = g().ChatMessage;
  await chat?.create({ ...data, speaker: chat.getSpeaker?.() });
}

/** Builds the end-of-turn card naming fighter groups out of fuel, or lost. */
export function buildEnduranceReportHtml(results: readonly EnduranceSweepResult[]): string {
  const lines = results.map((result) => {
    const name = escapeHtml(result.name);
    return result.status === "lost"
      ? `<p>${tr(`${REPORT}.fighterLost`, `${name} ran out of fuel and is lost.`, { name })}</p>`
      : `<p>${tr(`${REPORT}.fighterMustReturn`, `${name} is out of endurance and must return to a carrier (${result.turns} turn(s) dry).`, { name, turns: result.turns })}</p>`;
  });
  return wrapReport(tr(`${REPORT}.fighterEnduranceHeading`, "Fighter endurance"), lines);
}

/** Builds the chat-card HTML for a needle-beam strike. */
export function buildNeedleReportHtml(report: NeedleReport, names: FireReportNames): string {
  const attacker = escapeHtml(names.attacker);
  const target = escapeHtml(names.target);
  const system = escapeHtml(report.systemType);

  const heading = tr(`${REPORT}.needleHeading`, `${attacker} needle &rarr; ${target}`, { attacker, target });
  if (!report.fired) {
    const reason = escapeHtml(report.reason ?? "unable");
    return wrapReport(heading, [`<p>${tr(`${REPORT}.noStrike`, `No strike (${reason}).`, { reason })}</p>`]);
  }
  const body = report.hit
    ? `<p>${tr(`${REPORT}.needleHit`, `Needle beam knocked out the target's <strong>${system}</strong>.`, { system })}</p>`
    : `<p>${tr(`${REPORT}.needleMiss`, `Needle beam missed the target's ${system}.`, { system })}</p>`;
  return wrapReport(heading, [body]);
}

/** Builds the chat-card HTML for a salvo missile attack. */
export function buildSalvoReportHtml(report: SalvoReport, names: FireReportNames): string {
  const attacker = escapeHtml(names.attacker);
  const target = escapeHtml(names.target);
  const heading = tr(`${REPORT}.salvoHeading`, `${attacker} salvo &rarr; ${target}`, { attacker, target });
  if (!report.fired) {
    const reason = escapeHtml(report.reason ?? "unable");
    return wrapReport(heading, [`<p>${tr(`${REPORT}.noLaunch`, `No launch (${reason}).`, { reason })}</p>`]);
  }
  const intro = `<p>${tr(
    `${REPORT}.salvoIntro`,
    `${report.onTarget} on target, ${report.intercepted} intercepted, ` + `<strong>${report.survivors}</strong> hit.`,
    { onTarget: report.onTarget, intercepted: report.intercepted, survivors: report.survivors }
  )}</p>`;
  return wrapReport(heading, [intro, ...reportBodyLines(report, target)]);
}

/** Builds the chat-card HTML for a dogfight (fighter vs fighter). */
export function buildDogfightReportHtml(report: DogfightReport, names: FireReportNames): string {
  const attacker = escapeHtml(names.attacker);
  const target = escapeHtml(names.target);
  if (!report.fired) {
    const reason = escapeHtml(report.reason ?? "unable");
    return wrapReport(`${attacker} &times; ${target}`, [
      `<p>${tr(`${REPORT}.noDogfight`, `No dogfight (${reason}).`, { reason })}</p>`
    ]);
  }
  const lines = [
    `<p>${tr(`${REPORT}.dogfightAttackerKills`, `${attacker} shot down <strong>${report.attackerKills}</strong> fighter(s).`, {
      attacker,
      n: report.attackerKills
    })}</p>`,
    report.defenderReturned
      ? `<p>${tr(`${REPORT}.dogfightReturned`, `${target} returned fire: <strong>${report.defenderKills}</strong> killed.`, {
          target,
          n: report.defenderKills
        })}</p>`
      : `<p>${tr(`${REPORT}.dogfightNoReturn`, `${target} could not return fire.`, { target })}</p>`
  ];
  return wrapReport(tr(`${REPORT}.dogfightHeading`, `${attacker} &times; ${target} (dogfight)`, { attacker, target }), lines);
}

/**
 * Builds the pre-fire targeting card: one line per weapon showing whether it
 * bears and what it would do at this range, so a player sees their reach BEFORE
 * committing to fire (roadmap P1 #11). Rows come from the pure `previewTargeting`.
 */
export function buildTargetingReportHtml(
  rows: readonly TargetingRow[],
  names: FireReportNames,
  distanceMu: number
): string {
  const attacker = escapeHtml(names.attacker);
  const target = escapeHtml(names.target);
  const heading = tr(`${REPORT}.targetingHeading`, `${attacker} &rarr; ${target} (targeting)`, { attacker, target });
  const range = `<p>${tr(`${REPORT}.targetingRange`, `Range <strong>${Math.round(distanceMu)}mu</strong>.`, {
    n: Math.round(distanceMu)
  })}</p>`;

  const bearing = rows.filter((r) => r.status === "will-fire");
  if (bearing.length === 0) {
    return wrapReport(heading, [range, `<p><em>${tr(`${REPORT}.noWeaponBears`, `No weapon bears on the target.`)}</em></p>`]);
  }

  const items = rows
    .map((r) => {
      const label = `${escapeHtml(r.kind)}${r.kind === "beam" && r.dice ? "" : ""}`;
      const cls = r.status === "will-fire" ? "ft-bears" : "ft-no-bear";
      return `<li class="${cls}">${label}: ${escapeHtml(r.effect)}</li>`;
    })
    .join("");
  return wrapReport(heading, [range, `<ul class="ft-targeting">${items}</ul>`]);
}

/**
 * Builds the multi-FCS split-fire card (roadmap P2 #18): one block per engaged
 * target (its range + damage + threshold/destruction), the FCS count, and a note
 * of any weapons that could not be assigned (every slot committed elsewhere).
 * Rows come from the pure `fireShipSplit` orchestrator.
 */
export function buildSplitFireReportHtml(report: FireShipSplitReport, attackerName: string): string {
  const attacker = escapeHtml(attackerName);
  if (report.refused === "no-fcs") {
    return wrapReport(tr(`${REPORT}.splitHeadingRefused`, `${attacker} split fire`, { attacker }), [
      `<p>${tr(`${REPORT}.noFireControl`, `No fire control (cannot fire).`)}</p>`
    ]);
  }
  const blocks: string[] = [];
  if (report.perTarget.length === 0) {
    blocks.push(`<p><em>${tr(`${REPORT}.noTargetToEngage`, `No target in arc/range to engage.`)}</em></p>`);
  }
  for (const t of report.perTarget) {
    const name = escapeHtml(t.targetName ?? "Target");
    blocks.push(`<p>&rarr; <strong>${name}</strong></p>`);
    blocks.push(...reportBodyLines(t, name));
  }
  if (report.unassigned.length > 0) {
    blocks.push(
      `<p class="ft-unassigned">${tr(
        `${REPORT}.unassigned`,
        `${report.unassigned.length} weapon(s) unassigned (no free FCS / out of arc).`,
        { n: report.unassigned.length }
      )}</p>`
    );
  }
  return wrapReport(tr(`${REPORT}.splitHeading`, `${attacker} splits fire (${report.fcsCount} FCS)`, { attacker, n: report.fcsCount }), blocks);
}

/** Builds the chat card for an independent missile's strike on a ship (#15). */
export function buildMissileReportHtml(report: MissileAttackReport, targetName: string): string {
  const target = escapeHtml(targetName);
  const head = tr(`${REPORT}.missileHeading`, `Missile &rarr; ${target}`, { target });
  if (report.intercepted) {
    return wrapReport(head, [
      `<p>${tr(`${REPORT}.missileIntercepted`, `Point defence destroyed the missile before it struck.`)}</p>`
    ]);
  }
  if (!report.attacked) {
    const reason = escapeHtml(report.reason ?? "no target");
    return wrapReport(head, [`<p>${tr(`${REPORT}.noStrike`, `No strike (${reason}).`, { reason })}</p>`]);
  }
  const warhead = escapeHtml(report.warhead);
  const lines = [
    `<p>${tr(`${REPORT}.missileWarhead`, `${warhead} warhead: <strong>${report.totalDamage}</strong> damage.`, {
      warhead,
      n: report.totalDamage
    })}</p>`
  ];
  if (report.nominatedSystemKnockedOut) {
    lines.push(`<p>${tr(`${REPORT}.nominatedKnockedOut`, `The nominated system was knocked out.`)}</p>`);
  }
  if (report.thresholdsCrossed.length > 0) {
    lines.push(
      `<p>${tr(
        `${REPORT}.threshold`,
        `Threshold check (row ${report.thresholdsCrossed.join(", ")}): <strong>${report.systemsKnockedOut}</strong> system(s) knocked out.`,
        { rows: report.thresholdsCrossed.join(", "), n: report.systemsKnockedOut }
      )}</p>`
    );
  }
  if (report.destroyed) {
    lines.push(
      `<p class="ft-destroyed">${tr(`${REPORT}.destroyed`, `<strong>${target} destroyed.</strong>`, { name: target })}</p>`
    );
  }
  return wrapReport(head, lines);
}

/** Whether a missile remains in flight after an attack attempt (or no target). */
export function missileSurvives(
  report: Pick<MissileAttackReport, "attacked" | "intercepted"> | undefined,
  expired: boolean
): boolean {
  return !expired && (!report || (!report.attacked && !report.intercepted));
}

/** A resolved spinal-weapon shot for the chat card. */
export interface SpinalFireOutcome {
  weapon: "Nova Cannon" | "Wave Gun";
  outOfRange?: boolean;
  /** The target is not under the weapon's template (ahead along the centreline). */
  notInTemplate?: boolean;
  distance: number;
  totalDamage: number;
  thresholdsCrossed: number[];
  systemsKnockedOut: number;
  destroyed: boolean;
}

/** Builds the chat card for a spinal-mount weapon (Nova Cannon / Wave Gun) shot. */
export function buildSpinalReportHtml(outcome: SpinalFireOutcome, targetName: string): string {
  const target = escapeHtml(targetName);
  const weapon = escapeHtml(outcome.weapon);
  const head = tr(`${REPORT}.spinalHeading`, `${weapon} &rarr; ${target}`, { weapon, target });
  if (outcome.notInTemplate) {
    return wrapReport(head, [`<p>${tr(`${REPORT}.notInTemplate`, `Not under the template.`)}</p>`]);
  }
  if (outcome.outOfRange) {
    return wrapReport(head, [`<p>${tr(`${REPORT}.outOfRange`, `Out of range.`)}</p>`]);
  }
  return wrapReport(head, reportBodyLines(outcome, target));
}

// --- Injectable actions (testable core) -------------------------------------

export interface RoundControlApi {
  measure: FireContext["measure"];
  facing: FireContext["facing"];
  dice: FireContext["dice"];
  /** The engine's activation-order service (game.battleframe.rounds). */
  rounds?: RoundsApiLike;
  /** The engine's area service (game.battleframe.areas): the spinal templates' containment. */
  areas?: {
    capsule: (from: { x: number; y: number }, to: { x: number; y: number }, radius: number) => unknown;
    contains: (area: any, token: unknown, mode?: "base-overlap" | "centre") => boolean;
  };
  /** The engine's neutral chat-card builder (game.battleframe.chat). */
  chat?: {
    card: (spec: { title?: string; lines?: readonly string[]; cssClass?: string }) => string;
  };
}

/** Resolves one ship firing at another and returns the report + its HTML. */
export async function resolveFireBetween(
  attacker: FiringShip & { name?: string },
  target: FiringShip & { name?: string },
  api: RoundControlApi
): Promise<{ report: FireReport; html: string }> {
  const report = await fireShipAtTarget({
    attacker,
    target,
    context: { measure: api.measure, facing: api.facing, dice: api.dice },
    penetrating: fleetBookPenetrating(),
    aftFire: conditionalAftFire(attacker)
  });
  const html = buildFireReportHtml(report, {
    attacker: attacker.name ?? "Attacker",
    target: target.name ?? "Target"
  });
  return { report, html };
}

/**
 * Resolves a ship's plotted movement into the pivot-move-pivot-move path (final
 * velocity/course + the displacement waypoints), reading the ship's current
 * state off its system.
 */
export function resolveMovementPath(
  system: { velocity?: number; course?: number; thrust?: number; driveHits?: number },
  orderText: string
): MovementPath {
  return plotMovementPath(
    { velocity: system.velocity ?? 0, course: system.course ?? requireRules().courses },
    orderText,
    usableThrust(system)
  );
}

/** Pixels per mu for a scene grid ({size} px per {distance} units), floored at 1. */
export function pixelsPerMu(grid: { size?: number; distance?: number } | undefined): number {
  const size = grid?.size;
  const distance = grid?.distance;
  if (!size || !distance || size <= 0 || distance <= 0) {
    return 1;
  }
  return size / distance;
}

// --- Foundry glue -----------------------------------------------------------

interface FlagDocLike {
  getFlag: (scope: string, key: string) => unknown;
  setFlag: (scope: string, key: string, value: unknown) => Promise<unknown>;
  unsetFlag: (scope: string, key: string) => Promise<unknown>;
}

interface GlobalScope {
  game?: {
    user?: { isGM?: boolean; id?: string; targets?: { first?: () => unknown } };
    battleframe?: RoundControlApi;
    combats?: { active?: FlagDocLike };
    i18n?: {
      localize?: (key: string) => string;
      format?: (key: string, data?: Record<string, unknown>) => string;
    };
  };
  battleframe?: RoundControlApi;
  canvas?: {
    tokens?: { controlled?: any[]; placeables?: any[] };
    scene?: (FlagDocLike & { grid?: { size?: number; distance?: number } }) | undefined;
  };
  ui?: { notifications?: { warn?: (t: string) => void; error?: (t: string) => void; info?: (t: string) => void } };
  Hooks?: { on?: (event: string, cb: (...args: unknown[]) => void) => void };
  ChatMessage?: {
    create: (data: Record<string, unknown>) => Promise<unknown>;
    getSpeaker?: () => Record<string, unknown>;
  };
  Actor?: { createDocuments: (data: any[]) => Promise<unknown>; create: (data: any) => Promise<any> };
  foundry?: { applications?: { api?: { DialogV2?: { prompt: (opts: unknown) => Promise<unknown> } } } };
}

function g(): GlobalScope {
  return globalThis as unknown as GlobalScope;
}

function api(): RoundControlApi | undefined {
  const scope = g();
  return scope.game?.battleframe ?? scope.battleframe;
}

/**
 * A toast, localized: `key` names `battleframe-full-thrust.notify.<key>` in
 * `lang/en.json`; `fallback` is the English shown when no translation is loaded.
 */
function notify(kind: "warn" | "error" | "info", key: string, fallback: string, data?: Record<string, unknown>): void {
  g().ui?.notifications?.[kind]?.(`${MODULE_ID} | ${tr(`${MODULE_ID}.notify.${key}`, fallback, data)}`);
}

/**
 * Runs a scene-control tool action, containing any failure. Foundry invokes a
 * tool's `onClick`/`onChange` synchronously and ignores its return value, so the
 * bare `() => void someAsyncAction()` idiom lets a rejected Foundry write
 * (`ChatMessage.create`, `actor.update`, token ops) escape as an *unhandled
 * promise rejection* -- no try/catch, no feedback. Routing every handler through
 * this wrapper turns that into a logged warning + an error toast the user sees,
 * matching how GREATHELM / Simple Skirmish / InCountry already guard theirs.
 * `Promise.resolve().then(fn)` also captures a synchronous throw from the action.
 */
export function runGuarded(fn: () => unknown): void {
  void Promise.resolve()
    .then(fn)
    .catch((error) => {
      console.warn(`${MODULE_ID} | action failed`, error);
      notify("error", "actionFailed", `action failed -- see console`);
    });
}

function isGM(): boolean {
  return g().game?.user?.isGM === true;
}

/** The user's controlled token, or undefined with a warning. */
function controlledToken(): any | undefined {
  const controlled = g().canvas?.tokens?.controlled ?? [];
  if (controlled.length !== 1) {
    notify("warn", "selectOneShip", `select exactly one of your ships first`);
    return undefined;
  }
  return controlled[0];
}

/** The user's single targeted token, or undefined with a warning. */
function targetedToken(): any | undefined {
  const targets = g().game?.user?.targets;
  const first = targets && typeof targets.first === "function" ? targets.first() : undefined;
  if (!first) {
    notify("warn", "targetOneShip", `target one enemy ship (T over the token) first`);
    return undefined;
  }
  return first;
}

/** All of the user's targeted tokens (the Set), for multi-target split fire. */
function targetedTokens(): any[] {
  const targets = g().game?.user?.targets;
  if (!targets) {
    return [];
  }
  // Foundry's TargetSet is a Set; fall back to array-likes for test doubles.
  if (typeof (targets as any)[Symbol.iterator] === "function") {
    return Array.from(targets as Iterable<any>);
  }
  return Array.isArray(targets) ? targets : [];
}

function toFiringShip(token: any): (FiringShip & { name?: string }) | undefined {
  const actor = token?.actor;
  if (!actor) {
    return undefined;
  }
  return {
    token,
    name: token?.name ?? actor?.name,
    system: actor.system,
    update: (data: Record<string, unknown>) => actor.update(data),
    toggleStatusEffect: (id: string, opts: { active: boolean }) => actor.toggleStatusEffect(id, opts)
  };
}

/** Fire-tool action: resolve the controlled ship's fire at the targeted ship. */
export async function fireAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmResolvesFire", `only the GM resolves fire`);
    return;
  }
  const services = api();
  if (!services) {
    notify("error", "noServices", `the battleframe services were not found`);
    return;
  }
  const attackerToken = controlledToken();
  const targetToken = targetedToken();
  if (!attackerToken || !targetToken) {
    return;
  }
  // Fire only happens in the fire phase: during plotting a ship must not free-fire
  // (that skipped the whole turn order). The initiative/alternation gate below
  // then sequences who fires once the phase is open.
  if (!ensureFirePhase()) {
    return;
  }
  const context = { measure: services.measure, facing: services.facing, dice: services.dice };
  const attackerType = attackerToken?.actor?.type as string | undefined;
  const targetType = targetToken?.actor?.type as string | undefined;
  const attackerIsFighter = !!attackerType?.endsWith(FIGHTER_GROUP_ACTOR_TYPE);
  const targetIsFighter = !!targetType?.endsWith(FIGHTER_GROUP_ACTOR_TYPE);

  // Fighter vs fighter is a dogfight.
  if (attackerIsFighter && targetIsFighter) {
    const report = await resolveDogfight({
      attacker: { token: attackerToken, system: attackerToken.actor.system, update: (d: any) => attackerToken.actor.update(d) },
      defender: { token: targetToken, system: targetToken.actor.system, update: (d: any) => targetToken.actor.update(d) },
      context
    });
    await postReportCard({
      content: buildDogfightReportHtml(report, {
        attacker: attackerToken?.name ?? "Fighters",
        target: targetToken?.name ?? "Fighters"
      })
    });
    return;
  }

  const target = toFiringShip(targetToken);
  if (!target) {
    notify("warn", "targetNeedsShip", `the target needs a ship actor`);
    return;
  }

  // A fighter group attacks a ship differently (size dice, Nmu fore arc).
  if (attackerIsFighter) {
    const report = await fireFighterGroupAtTarget({
      group: { token: attackerToken, system: attackerToken.actor.system, update: (d: any) => attackerToken.actor.update(d) },
      target,
      context
    });
    const html = buildFighterReportHtml(report, {
      attacker: attackerToken?.name ?? "Fighters",
      target: targetToken?.name ?? "Target"
    });
    await postReportCard({ content: html });
    return;
  }

  const attacker = toFiringShip(attackerToken);
  if (!attacker) {
    notify("warn", "attackerNeedsShip", `the attacker needs a ship actor`);
    return;
  }

  // If a fire phase is running, enforce initiative + alternation: only the active
  // side's still-unfired ships may fire. With no fire phase, firing is free.
  const order = activeFireOrder();
  if (order && !canShipFire(order, shipSideOf(attackerToken), attackerToken.id)) {
    notify("warn", "notYourSide", `it is side ${order.activeSideId()}'s turn to fire (pick one of its ships)`, { side: order.activeSideId() });
    return;
  }

  const { html } = await resolveFireBetween(attacker, target, services);
  await postReportCard({ content: html });

  if (order) {
    await advanceFireOrder(order, attackerToken.id);
  }
}

/**
 * Split-fire tool: a multi-FCS ship divides its weapons across every ship the
 * GM has targeted (up to N = working FCS), firing each group in one action
 * (roadmap P2 #18). Falls back to the same initiative/alternation gate as Fire.
 */
export async function splitFireAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmResolvesFire", `only the GM resolves fire`);
    return;
  }
  const services = api();
  if (!services) {
    notify("error", "noServices", `the battleframe services were not found`);
    return;
  }
  const attackerToken = controlledToken();
  if (!attackerToken) {
    return;
  }
  if (!ensureFirePhase()) {
    return;
  }
  const targetTokens = targetedTokens();
  if (targetTokens.length === 0) {
    notify("warn", "targetShips", `target one or more enemy ships (T over each) first`);
    return;
  }
  const attacker = toFiringShip(attackerToken);
  if (!attacker) {
    notify("warn", "attackerNeedsShip", `the attacker needs a ship actor`);
    return;
  }
  const targets = targetTokens.map(toFiringShip).filter(Boolean) as (FiringShip & { name?: string })[];
  if (targets.length === 0) {
    notify("warn", "targetsNeedShips", `the targets need ship actors`);
    return;
  }

  const order = activeFireOrder();
  if (order && !canShipFire(order, shipSideOf(attackerToken), attackerToken.id)) {
    notify("warn", "notYourSide", `it is side ${order.activeSideId()}'s turn to fire (pick one of its ships)`, { side: order.activeSideId() });
    return;
  }

  const report = await fireShipSplit({
    attacker,
    targets,
    context: { measure: services.measure, facing: services.facing, dice: services.dice },
    penetrating: fleetBookPenetrating(),
    aftFire: conditionalAftFire(attacker)
  });
  await postReportCard({
    content: buildSplitFireReportHtml(report, attackerToken?.name ?? "Attacker")
  });

  if (order) {
    await advanceFireOrder(order, attackerToken.id);
  }
}

/**
 * The fire-phase gate Fire and Split Fire apply, for the weapons that resolve on
 * their own tool (Needle Beam, Fire Salvo): only in the fire phase, and only the
 * active side's still-unfired ships. It does not advance the order -- a ship fires
 * every weapon in one activation, and the Fire tool is what closes it.
 */
function mayFireNow(attackerToken: any): boolean {
  if (!ensureFirePhase()) {
    return false;
  }
  const order = activeFireOrder();
  if (order && !canShipFire(order, shipSideOf(attackerToken), attackerToken.id)) {
    notify("warn", "notYourSide", `it is side ${order.activeSideId()}'s turn to fire (pick one of its ships)`, { side: order.activeSideId() });
    return false;
  }
  return true;
}

/**
 * Done-Firing tool (GM): ends the controlled ship's fire activation without
 * resolving beams, and advances to the next side exactly as Fire does. This is
 * how a ship armed only with weapons that resolve on their own tool (needles,
 * salvos, spinal mounts) closes its activation. Same gate as Fire: fire phase
 * only, the active side's still-unfired ships only.
 */
export async function doneFiringAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmResolvesFire", `only the GM resolves fire`);
    return;
  }
  const shipToken = controlledToken();
  if (!shipToken) {
    return;
  }
  if (!ensureFirePhase()) {
    return;
  }
  const order = activeFireOrder();
  if (!order) {
    notify("warn", "noFireOrder", `no fire order is running -- begin the fire phase first`);
    return;
  }
  if (!canShipFire(order, shipSideOf(shipToken), shipToken.id)) {
    notify("warn", "notYourSide", `it is side ${order.activeSideId()}'s turn to fire (pick one of its ships)`, { side: order.activeSideId() });
    return;
  }
  const name = shipToken?.name ?? "ship";
  notify("info", "doneFiring", `${name} is done firing`, { name });
  await advanceFireOrder(order, shipToken.id);
}

/**
 * Whether the token HUD should offer Done firing for `token`: the same checks
 * `doneFiringAction` makes (GM, fire phase, a running fire order, and the token's
 * ship is one of the active side's unfired ships), but silent -- a HUD render must
 * not toast. Exported for the token-HUD wiring and its tests.
 */
export function mayShowDoneFiring(token: any): boolean {
  if (!isGM() || !token?.id || !firePhaseActive()) {
    return false;
  }
  const order = activeFireOrder();
  return order !== undefined && canShipFire(order, shipSideOf(token), token.id);
}

/**
 * Runs a DialogV2 prompt and returns its value, or `undefined` when the player cancelled
 * (DialogV2 resolves null or rejects when the dialog is closed). Callers treat `undefined`
 * as "do nothing", so cancelling never fires, launches, plots or moves anything.
 */
async function promptOrCancel<T>(dialog: { prompt: (config: any) => Promise<unknown> }, config: unknown): Promise<T | undefined> {
  try {
    const value = await dialog.prompt(config);
    return value === null || value === undefined ? undefined : (value as T);
  } catch {
    return undefined;
  }
}

/** Needle-tool action: snipe one nominated system on the targeted ship. */
export async function needleAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmResolvesFire", `only the GM resolves fire`);
    return;
  }
  const services = api();
  if (!services) {
    notify("error", "noServices", `the battleframe services were not found`);
    return;
  }
  const attackerToken = controlledToken();
  const targetToken = targetedToken();
  if (!attackerToken || !targetToken) {
    return;
  }
  const target = toFiringShip(targetToken);
  if (!target || !attackerToken.actor) {
    notify("warn", "bothNeedShips", `both tokens need a ship actor`);
    return;
  }
  if (!mayFireNow(attackerToken)) {
    return;
  }

  // Nominate which system to snipe.
  const dialog = g().foundry?.applications?.api?.DialogV2;
  let systemType: SystemRef["type"] = "fcs";
  if (dialog?.prompt) {
    const options = ["fcs", "drive", "screen", "pds", "weapon"]
      .map((t) => `<option value="${t}">${tr(`${DIALOG}.system.${t}`, t)}</option>`)
      .join("");
    const value = await promptOrCancel<string>(dialog as any, {
      window: { title: tr(`${DIALOG}.needleTitle`, "Full Thrust: Needle Beam -- target system") },
      content: `<p>${tr(`${DIALOG}.needleSystem`, "System to snipe:")}</p><select name="system">${options}</select>`,
      ok: {
        label: tr(`${DIALOG}.needleOk`, "Fire"),
        callback: (_event: unknown, button: any) => button?.form?.elements?.system?.value ?? "fcs"
      }
    });
    if (value === undefined) {
      return; // cancelled: do not fire
    }
    systemType = value as SystemRef["type"];
  }

  const report = await fireNeedleAtSystem({
    attacker: { token: attackerToken, system: attackerToken.actor.system },
    target,
    systemType,
    context: { measure: services.measure, facing: services.facing, dice: services.dice }
  });
  const html = buildNeedleReportHtml(report, {
    attacker: attackerToken?.name ?? "Attacker",
    target: targetToken?.name ?? "Target"
  });
  await postReportCard({ content: html });
}

/** Salvo-tool action: launch a salvo at the targeted ship. */
export async function salvoAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmResolvesFire", `only the GM resolves fire`);
    return;
  }
  const services = api();
  if (!services) {
    notify("error", "noServices", `the battleframe services were not found`);
    return;
  }
  const attackerToken = controlledToken();
  const targetToken = targetedToken();
  if (!attackerToken || !targetToken) {
    return;
  }
  const target = toFiringShip(targetToken);
  if (!target || !attackerToken.actor) {
    notify("warn", "bothNeedShips", `both tokens need a ship actor`);
    return;
  }
  if (!mayFireNow(attackerToken)) {
    return;
  }

  const report = await resolveSalvoAtTarget({
    attacker: {
      token: attackerToken,
      system: attackerToken.actor.system,
      update: (data: Record<string, unknown>) => attackerToken.actor.update(data)
    },
    target,
    context: { measure: services.measure, facing: services.facing, dice: services.dice }
  });
  const html = buildSalvoReportHtml(report, {
    attacker: attackerToken?.name ?? "Attacker",
    target: targetToken?.name ?? "Target"
  });
  await postReportCard({ content: html });
}

/**
 * Targeting-tool action: preview which of the controlled ship's weapons bear on
 * the targeted ship, and their effect at this range, WITHOUT firing (roadmap P1
 * #11). Available to players (it only reads their own ship's reach); the card is
 * whispered to the acting user so it does not clutter the shared log.
 */
export async function checkTargetingAction(): Promise<void> {
  const services = api();
  if (!services) {
    notify("error", "noServices", `the battleframe services were not found`);
    return;
  }
  const attackerToken = controlledToken();
  const targetToken = targetedToken();
  if (!attackerToken || !targetToken) {
    return;
  }
  const attacker = toFiringShip(attackerToken);
  if (!attacker || !attacker.system) {
    notify("warn", "selectShipTargeting", `select one of your ships to check its targeting`);
    return;
  }

  const distance = services.measure.between(attackerToken, targetToken, "centre-to-centre").distance;
  const bearing = services.facing.bearingOf(attackerToken, targetToken);
  const weapons = (attacker.system.weapons ?? []) as any[];
  const rows = previewTargeting({ weapons, distanceMu: distance, bearing, aftFire: conditionalAftFire(attacker) });

  const html = buildTargetingReportHtml(
    rows,
    { attacker: attackerToken?.name ?? "Attacker", target: targetToken?.name ?? "Target" },
    distance
  );
  const userId = g().game?.user?.id;
  await postReportCard({
    content: html,
    whisper: userId ? [userId] : undefined
  });
}

// --- Independent (More Thrust) missiles: launch + phase ---------------------

/** The active scene document (holds the missile list flag). */
function missileScene(): FlagDocLike | undefined {
  return g().canvas?.scene as FlagDocLike | undefined;
}

/** Reads the scene's active-missile list (empty if none). */
function loadMissiles(): ActiveMissile[] {
  const scene = missileScene();
  const raw = scene?.getFlag?.(MODULE_ID, ACTIVE_MISSILES_FLAG);
  return Array.isArray(raw) ? (raw as ActiveMissile[]) : [];
}

/** Persists the missile list to the scene and redraws the markers. */
async function saveMissiles(missiles: ActiveMissile[]): Promise<void> {
  const scene = missileScene();
  if (missiles.length > 0) {
    await scene?.setFlag?.(MODULE_ID, ACTIVE_MISSILES_FLAG, missiles);
  } else {
    await scene?.unsetFlag?.(MODULE_ID, ACTIVE_MISSILES_FLAG);
  }
  drawMissiles(missiles);
  if (missiles.length === 0) {
    clearMissiles();
  }
}

/** A missile's forward unit vector (screen space, y down) for a given course. */
function courseForward(course: number): { fx: number; fy: number } {
  const rad = (courseRotation(course) * Math.PI) / 180;
  return { fx: Math.sin(rad), fy: -Math.cos(rad) };
}

/**
 * Launch-Missile tool: the controlled ship fires an independent missile forward
 * along its own course. The missile is placed just ahead of the ship and joins
 * the active-missile list; it flies on its own in the missile phase.
 */
export async function launchMissileAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmLaunchesMissiles", `only the GM launches missiles`);
    return;
  }
  const token = controlledToken();
  if (!token?.actor) {
    return;
  }
  const scale = tokenScale(token);
  const start = tokenStartPx(token);
  const course = Number(token.actor.system?.course ?? 12);
  const disposition = Number(token.document?.disposition ?? 0);
  const { fx, fy } = courseForward(course);
  // Place the missile ~Nmu ahead of the ship's centre so it clears the hull.
  const offset = (token?.w ?? 0) / 2 + 2 * scale;

  // Pick the warhead (and, for Needle, the system to snipe).
  const picked = await pickWarhead();
  if (!picked) {
    return;
  }
  const { warhead, systemType } = picked;

  const missiles = loadMissiles();
  const id = `m${missiles.length}-${course}-${disposition}`;
  missiles.push({
    id,
    x: start.x + fx * offset,
    y: start.y + fy * offset,
    course,
    turnsLived: 0,
    warhead,
    systemType,
    ownerDisposition: disposition
  });
  await saveMissiles(missiles);
  notify("info", "missileLaunched", `${warhead} missile launched (course ${course})`, { warhead, course });
}

/** Prompts for a missile warhead (and, for Needle, the target system). */
async function pickWarhead(): Promise<{ warhead: MissileWarhead; systemType?: string } | undefined> {
  const dialog = g().foundry?.applications?.api?.DialogV2;
  if (!dialog?.prompt) {
    return { warhead: "normal" };
  }
  const warheadOpts = ["normal", "emp", "needle"]
    .map((w) => `<option value="${w}">${tr(`${DIALOG}.warheadKind.${w}`, w)}</option>`)
    .join("");
  const systemOpts = ["fcs", "drive", "screen", "pds", "weapon"]
    .map((t) => `<option value="${t}">${tr(`${DIALOG}.system.${t}`, t)}</option>`)
    .join("");
  const result = await promptOrCancel<{ warhead: string; system: string }>(dialog as any, {
    window: { title: tr(`${DIALOG}.warheadTitle`, "Full Thrust: Launch Missile -- warhead") },
    content:
      `<p>${tr(`${DIALOG}.warhead`, "Warhead:")}</p><select name="warhead">${warheadOpts}</select>` +
      `<p>${tr(`${DIALOG}.warheadNeedleSystem`, "Needle target system (Needle warhead only):")}</p><select name="system">${systemOpts}</select>`,
    ok: {
      label: tr(`${DIALOG}.warheadOk`, "Launch"),
      callback: (_event: unknown, button: any) => ({
        warhead: button?.form?.elements?.warhead?.value ?? "normal",
        system: button?.form?.elements?.system?.value ?? "fcs"
      })
    }
  });
  if (!result) {
    return undefined; // cancelled: do not launch
  }
  const warhead = (result.warhead as MissileWarhead) ?? "normal";
  return warhead === "needle" ? { warhead, systemType: result.system ?? "fcs" } : { warhead };
}

/** A synthetic token-like object so the engine measure/facing can read a missile. */
function missileToken(missile: ActiveMissile, scene: unknown): unknown {
  return { center: { x: missile.x, y: missile.y }, scene, document: { rotation: courseRotation(missile.course) } };
}

/**
 * Missile-phase tool (GM): advance every active missile one move, resolve a
 * strike on the nearest eligible enemy ship (≤Nmu, not in the missile's rear
 * arc), and remove missiles that struck or burned out (multi-turn life).
 */
export async function advanceMissilesAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmMissilePhase", `only the GM runs the missile phase`);
    return;
  }
  if (loadMissiles().length === 0) {
    notify("info", "noMissiles", `no missiles in flight`);
    return;
  }
  await advanceMissilesCore();
}

/** The missile-phase work, ungated (also driven by the player-ready turn advance). */
async function advanceMissilesCore(): Promise<void> {
  const services = api();
  if (!services) {
    return;
  }
  const missiles = loadMissiles();
  if (missiles.length === 0) {
    return;
  }
  const context = { measure: services.measure, facing: services.facing, dice: services.dice };
  const scene = missileScene();
  const scale = tokenScale(controlledToken() ?? { document: { parent: { grid: g().canvas?.scene?.grid } } });
  const shipTokens = (g().canvas?.tokens?.placeables ?? []).filter(
    (t: any) => typeof t?.actor?.type === "string" && t.actor.type.endsWith(SHIP_ACTOR_TYPE)
  );

  const survivors: ActiveMissile[] = [];
  for (const before of missiles) {
    const moved = advanceMissile(before, 0, scale);
    const mToken = missileToken(moved, scene);

    // Nearest eligible enemy ship (other disposition, in range, not in rear arc).
    let best: { token: any; distance: number } | undefined;
    for (const st of shipTokens) {
      if (Number(st?.document?.disposition ?? 0) === moved.ownerDisposition) {
        continue;
      }
      const distance = context.measure.between(mToken, st, "centre-to-centre").distance;
      const bearing = context.facing.bearingOf(mToken, st);
      if (missileCanAttack(distance, bearing) && (!best || distance < best.distance)) {
        best = { token: st, distance };
      }
    }

    let report: MissileAttackReport | undefined;
    if (best) {
      const target = toFiringShip(best.token);
      if (target) {
        report = await resolveMissileAttack({ missile: { token: mToken }, target, warhead: moved.warhead, systemType: moved.systemType as any, context });
        await postReportCard({
          content: buildMissileReportHtml(report, best.token?.name ?? "Target")
        });
      }
    }

    const expired = missileExpired(moved);
    if (missileSurvives(report, expired)) {
      survivors.push(moved);
    } else if (!report?.attacked && !report?.intercepted && expired) {
      notify("info", "missileBurnedOut", `a missile burned out`);
    }
  }

  await saveMissiles(survivors);
}

/**
 * Resolves a spinal-mount weapon's blast against the targeted ship: roll the
 * given dice, sum the faces for damage (screens give no protection), apply it +
 * a threshold check, and post the card. Shared by the Nova Cannon + Wave Gun
 * tools. SIMPLIFICATION: resolves directly against one chosen target (like the
 * salvo tool); the swept/expanding MeasuredTemplate that would auto-select every
 * ship under it, and the Wave Gun charge cycle, are deferred.
 */
async function resolveSpinalWeapon(
  weapon: "Nova Cannon" | "Wave Gun",
  diceCount: number,
  distance: number,
  target: FiringShip & { name?: string },
  targetName: string,
  damageOf: (faces: readonly number[]) => number,
  services: RoundControlApi
): Promise<void> {
  if (diceCount <= 0) {
    await postReportCard({
      content: buildSpinalReportHtml(
        { weapon, outOfRange: true, distance, totalDamage: 0, thresholdsCrossed: [], systemsKnockedOut: 0, destroyed: false },
        targetName
      )
    });
    return;
  }
  const faces = await services.dice.rollPool(diceCount, requireRules().dieSize, { rulesetId: MODULE_ID, flavor: weapon });
  const damage = damageOf(faces);
  const outcome = await applyDamageAndThreshold(target, damage, services.dice);
  await postReportCard({
    content: buildSpinalReportHtml({ weapon, distance, totalDamage: damage, ...outcome }, targetName)
  });
}

/**
 * Whether the target's centre is under the weapon's template, laid ahead of the
 * attacker along its facing (`combat/spinal-template.ts`). Without the engine's
 * area or facing service there is no geometry to test, and the shot resolves
 * against the chosen target as it did before.
 */
function spinalTemplateCatches(
  attackerToken: any,
  targetToken: any,
  segments: readonly TemplateSegment[],
  services: RoundControlApi
): boolean {
  const areas = services.areas;
  const facingOf = (services.facing as { facingOf?: (token: unknown) => number }).facingOf;
  if (!areas || !facingOf || !attackerToken?.center) {
    return true;
  }
  const capsules = templateCapsules(attackerToken.center, facingOf(attackerToken), tokenScale(attackerToken), segments, areas.capsule);
  // Centre containment: Full Thrust scenes are in mu, and the engine cannot size a
  // base in mu (it converts through millimetres), so every range here is centre-to-centre.
  return capsules.some((area) => areas.contains(area, targetToken, "centre"));
}

/** Posts the miss card for a target the template does not reach. */
async function postNotInTemplate(weapon: SpinalFireOutcome["weapon"], distance: number, targetName: string): Promise<void> {
  await postReportCard({
    content: buildSpinalReportHtml(
      { weapon, notInTemplate: true, distance, totalDamage: 0, thresholdsCrossed: [], systemsKnockedOut: 0, destroyed: false },
      targetName
    )
  });
}

/** Shared setup for a spinal tool: GM check + controlled/targeted ship + range. */
function spinalContext():
  | { services: RoundControlApi; attackerToken: any; targetToken: any; target: FiringShip & { name?: string }; targetName: string; distance: number }
  | undefined {
  if (!isGM()) {
    notify("warn", "gmSpinal", `only the GM fires spinal weapons`);
    return undefined;
  }
  const services = api();
  if (!services) {
    notify("error", "noServices", `the battleframe services were not found`);
    return undefined;
  }
  const attackerToken = controlledToken();
  const targetToken = targetedToken();
  if (!attackerToken || !targetToken) {
    return undefined;
  }
  const target = toFiringShip(targetToken);
  if (!target) {
    notify("warn", "targetNeedsShip", `the target needs a ship actor`);
    return undefined;
  }
  // The fire-order gate Needle Beam and Fire Salvo take: fire phase only, the
  // active side's unfired ships only. Like them it leaves the order for Fire or
  // Done Firing to close.
  if (!mayFireNow(attackerToken)) {
    return undefined;
  }
  const distance = services.measure.between(attackerToken, targetToken, "centre-to-centre").distance;
  return { services, attackerToken, targetToken, target, targetName: targetToken?.name ?? "Target", distance };
}

/** Nova-Cannon tool: fire the turn-1 blast (N dice, screens ignored) at the target. */
export async function fireNovaCannonAction(): Promise<void> {
  const ctx = spinalContext();
  if (!ctx) {
    return;
  }
  // First turn of its life only; the later turns' sweep is not built (see the roadmap).
  if (!spinalTemplateCatches(ctx.attackerToken, ctx.targetToken, novaTemplateSegments(1), ctx.services)) {
    await postNotInTemplate("Nova Cannon", ctx.distance, ctx.targetName);
    return;
  }
  await resolveSpinalWeapon("Nova Cannon", novaCannonDiceForTurn(1), ctx.distance, ctx.target, ctx.targetName, novaCannonDamage, ctx.services);
}

/**
 * Charge-Wave-Gun tool (GM): spend a turn charging the controlled ship's Wave Gun
 * — roll N dice and accumulate; it is ready to fire at a stored total of 6+.
 */
export async function chargeWaveGunAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmWaveGun", `only the GM charges the Wave Gun`);
    return;
  }
  const services = api();
  const ship = controlledToken();
  if (!services || !ship?.actor) {
    return;
  }
  const current = Number(ship.actor.getFlag?.(MODULE_ID, WAVE_GUN_CHARGE_FLAG) ?? 0);
  const [face] = await services.dice.rollPool(1, requireRules().dieSize, { rulesetId: MODULE_ID, flavor: "Wave Gun charge" });
  const next = waveGunChargeAfterTurn(current, face ?? 0);
  await ship.actor.setFlag?.(MODULE_ID, WAVE_GUN_CHARGE_FLAG, next);
  const full = requireRules().waveGunFullCharge;
  notify(
    "info",
    waveGunIsCharged(next) ? "waveGunReady" : "waveGunCharge",
    `Wave Gun charge ${next}/${full}${waveGunIsCharged(next) ? " -- ready to fire" : ""}`,
    { charge: next, full }
  );
}

/** Wave-Gun tool: fire at the target if charged (6+); firing discharges it. */
export async function fireWaveGunAction(): Promise<void> {
  const ctx = spinalContext();
  if (!ctx) {
    return;
  }
  const ship = controlledToken();
  const charge = Number(ship?.actor?.getFlag?.(MODULE_ID, WAVE_GUN_CHARGE_FLAG) ?? 0);
  if (!waveGunIsCharged(charge)) {
    const full = requireRules().waveGunFullCharge;
    notify("warn", "waveGunNotCharged", `Wave Gun not charged (${charge}/${full}) -- use Charge Wave Gun first`, { charge, full });
    return;
  }
  if (!spinalTemplateCatches(ctx.attackerToken, ctx.targetToken, waveGunTemplateSegments(), ctx.services)) {
    // A miss is still a shot: the charge is spent, as it is on an out-of-range one.
    await postNotInTemplate("Wave Gun", ctx.distance, ctx.targetName);
    await ship?.actor?.setFlag?.(MODULE_ID, WAVE_GUN_CHARGE_FLAG, waveGunChargeAfterFiring());
    return;
  }
  await resolveSpinalWeapon("Wave Gun", waveGunDiceAtRange(ctx.distance), ctx.distance, ctx.target, ctx.targetName, waveGunDamage, ctx.services);
  await ship?.actor?.setFlag?.(MODULE_ID, WAVE_GUN_CHARGE_FLAG, waveGunChargeAfterFiring());
}

/**
 * Move-Fighters tool: advance the controlled fighter group toward the targeted
 * ship, up to its move allowance (Nmu / Nmu Fast), stopping at the edge of its
 * Nmu strike range (never overshooting onto the hull). Reuses the pure
 * `canReachToAttack`; the token then fires with the normal Fire tool. Available to
 * the group's owner (they move their own fighters).
 */
export async function fighterMoveAction(): Promise<void> {
  const groupToken = controlledToken();
  const targetToken = targetedToken();
  if (!groupToken || !targetToken) {
    return;
  }
  const type = groupToken.actor?.type as string | undefined;
  if (!type?.endsWith(FIGHTER_GROUP_ACTOR_TYPE)) {
    notify("warn", "selectFighters", `select one of your fighter groups to move`);
    return;
  }
  const ppm = tokenScale(groupToken);
  const from = tokenStartPx(groupToken);
  const to = tokenStartPx(targetToken);
  // The reach math is in mu; convert the token centres px → mu and back.
  const reach = canReachToAttack(
    { x: from.x / ppm, y: from.y / ppm },
    { x: to.x / ppm, y: to.y / ppm },
    groupToken.actor?.system?.fighterType
  );
  const doc = groupToken.document;
  const halfW = (groupToken.w ?? 0) / 2;
  const halfH = (groupToken.h ?? 0) / 2;
  await doc?.update?.({ x: reach.intercept.x * ppm - halfW, y: reach.intercept.y * ppm - halfH });
  const short = Math.round(reach.distanceToTarget);
  notify(
    "info",
    reach.canAttack ? "fightersInRange" : "fightersShort",
    `fighters moved${reach.canAttack ? " — in strike range" : ` — ${short}mu short`}`,
    { short }
  );
}

/**
 * Launch-Fighters tool (GM): a controlled carrier (a ship with fighter bays)
 * deploys one 6-fighter group token beside it, up to its bay capacity. The
 * carrier tracks how many groups are out via a flag. A launched group is a fresh
 * full-strength group (the bay's contents are not individually modelled).
 */
export async function launchFightersAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmLaunchesFighters", `only the GM launches fighters`);
    return;
  }
  const carrier = controlledToken();
  if (!carrier?.actor) {
    return;
  }
  const bays = Number(carrier.actor.system?.bays ?? 0);
  if (bays <= 0) {
    notify("warn", "noBays", `that ship has no fighter bays (set system.bays)`);
    return;
  }
  const deployed = Number(carrier.actor.getFlag?.(MODULE_ID, LAUNCHED_GROUPS_FLAG) ?? 0);
  if (deployed >= bayCapacity(bays).groups) {
    notify("info", "baysFull", `all ${bays} bay(s) are empty -- recover a group first`, { bays });
    return;
  }

  const disposition = Number(carrier.document?.disposition ?? 0);
  const start = tokenStartPx(carrier);
  const scale = tokenScale(carrier);
  const offset = (carrier?.w ?? 0) / 2 + 2 * scale;
  const group = await g().Actor?.create?.({
    name: `${carrier.name ?? "Carrier"} Wing ${deployed + 1}`,
    type: `${MODULE_ID}.${FIGHTER_GROUP_ACTOR_TYPE}`,
    system: { size: requireRules().fighterGroupMax }
  });
  if (!group?.getTokenDocument) {
    notify("error", "fighterCreateFailed", `could not create the fighter group`);
    return;
  }
  // Link the token to its actor so recovery can delete both cleanly (an unlinked
  // token owns a synthetic actor that vanishes with the token, double-deleting).
  const td = await group.getTokenDocument({ x: start.x + offset, y: start.y - offset, disposition, width: 1, height: 1, actorLink: true });
  await carrier.document?.parent?.createEmbeddedDocuments?.("Token", [td.toObject()]);
  await carrier.actor.setFlag?.(MODULE_ID, LAUNCHED_GROUPS_FLAG, deployed + 1);
  notify("info", "fightersLaunched", `launched a fighter group (${deployed + 1}/${bayCapacity(bays).groups} bays used)`, { used: deployed + 1, total: bayCapacity(bays).groups });
}

/**
 * Recover-Fighters tool (GM): a controlled carrier lands the nearest friendly
 * fighter group within docking reach (removing its token + actor), freeing a bay.
 */
export async function recoverFightersAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmRecoversFighters", `only the GM recovers fighters`);
    return;
  }
  const services = api();
  const carrier = controlledToken();
  if (!services || !carrier?.actor) {
    return;
  }
  const deployed = Number(carrier.actor.getFlag?.(MODULE_ID, LAUNCHED_GROUPS_FLAG) ?? 0);
  const recovered = Number(carrier.actor.getFlag?.(MODULE_ID, RECOVERED_THIS_TURN_FLAG) ?? 0);
  const bays = Number(carrier.actor.system?.bays ?? 0);
  // launchedThisTurn and isTrueCarrier only bear on launching, not on this check.
  if (!carrierCanRecover({ bays, aboard: bays - deployed, isTrueCarrier: false, launchedThisTurn: 0, recoveredThisTurn: recovered })) {
    notify("warn", "recoveryLimit", `this carrier cannot recover another group this turn`);
    return;
  }
  const disposition = Number(carrier.document?.disposition ?? 0);
  // Nearest friendly fighter group within its own move of the carrier.
  const groups = (g().canvas?.tokens?.placeables ?? []).filter(
    (t: any) => typeof t?.actor?.type === "string" && t.actor.type.endsWith(FIGHTER_GROUP_ACTOR_TYPE) && Number(t?.document?.disposition ?? 0) === disposition
  );
  let best: { token: any; distance: number } | undefined;
  for (const gp of groups) {
    const distance = services.measure.between(gp, carrier, "centre-to-centre").distance;
    if (distance <= fighterMaxMove(gp.actor.system?.fighterType) && (!best || distance < best.distance)) {
      best = { token: gp, distance };
    }
  }
  if (!best) {
    notify("warn", "noGroupInReach", `no friendly fighter group within reach to recover`);
    return;
  }
  const groupActor = best.token.actor;
  // Decrement the bay count FIRST so a delete hiccup can't strand the flag.
  await carrier.actor.setFlag?.(MODULE_ID, LAUNCHED_GROUPS_FLAG, Math.max(0, deployed - 1));
  await carrier.actor.setFlag?.(MODULE_ID, RECOVERED_THIS_TURN_FLAG, recovered + 1);
  try {
    await best.token.document?.delete?.();
    await groupActor?.delete?.();
  } catch {
    /* the token may take its (linked) actor with it; a leftover is harmless */
  }
  notify("info", "fightersRecovered", `recovered a fighter group (${Math.max(0, deployed - 1)} still out)`, { out: Math.max(0, deployed - 1) });
}

/**
 * Vector-Move tool (optional FT2 vector mode): the controlled ship advances by
 * its persistent velocity vector, then a vector order (e.g. `MD6,TP2`) nudges the
 * velocity/facing. Distinct from the cinematic Plot/Execute flow — for groups
 * that play true Newtonian movement. Reuses the pure `movement/vector.ts`.
 */
export async function vectorMoveAction(): Promise<void> {
  const token = controlledToken();
  if (!token?.actor) {
    return;
  }
  const system = token.actor.system ?? {};
  const facing = Number(system.course ?? 12);
  const velocity = { vx: Number(system.vx ?? 0), vy: Number(system.vy ?? 0) };

  let orderText = "";
  const dialog = g().foundry?.applications?.api?.DialogV2;
  if (dialog?.prompt) {
    const vectorOrder = await promptOrCancel<string>(dialog as any, {
      window: { title: tr(`${DIALOG}.vectorTitle`, "Full Thrust: Vector Move (MD = burn, TP/TS = turn, PP/PS/PR = thrusters)") },
      content: `<p>${tr(`${DIALOG}.vectorOrder`, "Vector order (e.g. <code>MD6,TP2</code>):")}</p><input type="text" name="order" value="" autofocus />`,
      ok: { label: tr(`${DIALOG}.vectorOk`, "Move"), callback: (_e: unknown, button: any) => button?.form?.elements?.order?.value ?? "" }
    });
    if (vectorOrder === undefined) {
      return; // cancelled: the ship does not move
    }
    orderText = vectorOrder;
  }

  const manoeuvres = parseVectorOrder(orderText);
  const check = checkManoeuvres(manoeuvres, usableThrust(system));
  if (!check.legal) {
    notify("warn", "illegalVector", `illegal vector order (${check.reason})`, { reason: check.reason });
    return;
  }
  if (manoeuvres.some((m) => m.kind === "main-drive" && m.points > 0)) {
    await token.actor.setFlag?.(MODULE_ID, THRUSTED_THIS_TURN_FLAG, true);
  }
  const next = resolveTurn({ position: { vx: 0, vy: 0 }, velocity, facing }, manoeuvres);

  const scale = tokenScale(token);
  const doc = token.document;
  const startX = doc?.x ?? 0;
  const startY = doc?.y ?? 0;
  await doc?.update?.({
    x: startX + next.position.vx * scale,
    y: startY + next.position.vy * scale,
    rotation: courseRotation(next.facing)
  });
  const speed = Math.round(velocityMagnitude(next.velocity));
  await token.actor.update({
    "system.vx": next.velocity.vx,
    "system.vy": next.velocity.vy,
    "system.course": next.facing,
    "system.velocity": speed
  });
  notify("info", "vectorMoved", `vector move -- speed ${speed}mu, course ${next.facing}`, { speed, course: next.facing });
}

/**
 * Fire-Arcs tool: pin/unpin the fire-arc ring on ship tokens so a player can see
 * their fleet's arcs at a glance (hovering already shows a ship's arcs transiently
 * — this keeps them on). Toggles the controlled ships, or every ship on the scene
 * if none is selected: if any are pinned it clears all, else it pins all.
 */
export function toggleArcsAction(): void {
  const isShip = (t: any) => typeof t?.actor?.type === "string" && t.actor.type.endsWith(SHIP_ACTOR_TYPE);
  const controlled = (g().canvas?.tokens?.controlled ?? []).filter(isShip);
  const ships = controlled.length > 0 ? controlled : (g().canvas?.tokens?.placeables ?? []).filter(isShip);
  if (ships.length === 0) {
    notify("info", "noArcShips", `no ship tokens to show fire arcs for`);
    return;
  }
  const wantPinned = !ships.some(isArcPinned);
  for (const t of ships) {
    if (isArcPinned(t) !== wantPinned) {
      toggleArcPin(t);
    }
  }
}

/**
 * The conditional aft-fire option for a firing ship: absent unless the world enabled
 * the layer, else whether this ship has thrusted this turn.
 */
export function conditionalAftFire(ship: { token: unknown }): AftFireOption | undefined {
  if (!(g().game as any)?.settings?.get?.(MODULE_ID, "conditionalAftFire")) {
    return undefined;
  }
  // The firing-ship wrapper carries no flags of its own; they live on the token's Actor.
  const actor = (ship.token as { actor?: { getFlag?: (scope: string, key: string) => unknown } } | null)?.actor;
  return { thrusted: actor?.getFlag?.(MODULE_ID, THRUSTED_THIS_TURN_FLAG) === true };
}

/** Whether the world has enabled the Fleet Book penetrating-damage layer. */
function fleetBookPenetrating(): boolean {
  return !!(g().game as any)?.settings?.get?.(MODULE_ID, "penetratingDamage");
}

/** The scene grid pixels-per-mu for the token's scene. */
function tokenScale(token: any): number {
  return pixelsPerMu(token?.document?.parent?.grid ?? g().canvas?.scene?.grid);
}

/** The token's centre in pixels (falls back to its top-left document position). */
function tokenStartPx(token: any): { x: number; y: number } {
  return token?.center ?? { x: token?.document?.x ?? 0, y: token?.document?.y ?? 0 };
}

/**
 * Plot-tool action (Order Plotting phase): the owner enters a movement order and
 * sees a LOCAL preview line-and-arrow of the resulting pivot-move-pivot path form
 * as they type. The order is stored SECRETLY on the ship (an owner/GM-only flag);
 * the token does NOT move. All plotted ships move together later, on Execute
 * Maneuvers -- so the opponent sees nothing until the reveal.
 */
export async function plotAction(): Promise<void> {
  const token = controlledToken();
  if (!token?.actor) {
    return;
  }
  const system = token.actor.system ?? {};
  // The ship's thrust budget (post drive-damage). The spinner caps at this so an
  // over-thrust order can't be entered; the Plot button also disables on any
  // illegal order (turning spends thrust too, and the raw field can be typed).
  const maxThrust = usableThrust(system);
  const scale = tokenScale(token);
  const startPx = tokenStartPx(token);

  const redraw = (orderText: string): boolean => {
    const path = resolveMovementPath(system, orderText);
    drawMovementPreview(previewPointsPx(startPx, path, scale), path.legal);
    return path.legal;
  };

  const dialog = g().foundry?.applications?.api?.DialogV2;
  let orderText = "";
  if (dialog?.prompt) {
    redraw(""); // show the "no change" start state
    const value = await promptOrCancel<string>(dialog as any, {
      window: { title: tr(`${DIALOG}.plotTitle`, "Full Thrust: Plot Movement (hidden until execute)") },
      content:
        `<div class="ft-plot-builder">` +
        `<div class="ft-plot-row"><label>${tr(`${DIALOG}.plotThrust`, `Thrust (max ${maxThrust})`, { maxThrust })}</label>` +
        `<button type="button" data-thrust="-1">&minus;</button>` +
        `<span class="ft-thrust-val">0</span>` +
        `<button type="button" data-thrust="1">+</button></div>` +
        `<div class="ft-plot-row"><label>${tr(`${DIALOG}.plotTurn`, "Turn")}</label>` +
        `<button type="button" data-turn="P2">P2</button>` +
        `<button type="button" data-turn="P1">P1</button>` +
        `<button type="button" data-turn="0">0</button>` +
        `<button type="button" data-turn="S1">S1</button>` +
        `<button type="button" data-turn="S2">S2</button></div>` +
        `</div>` +
        `<p>${tr(`${DIALOG}.plotOrder`, "Order (editable — e.g. <code>+4,P2</code>):")}</p><input type="text" name="order" value="+0" autofocus />`,
      render: (_event: unknown, dlg: any) => {
        const root = dlg?.element;
        const input = root?.querySelector?.('input[name="order"]');
        const thrustVal = root?.querySelector?.(".ft-thrust-val");
        const okButton = root?.querySelector?.('button[data-action="ok"]');
        const setLegal = (legal: boolean): void => {
          if (okButton) {
            okButton.disabled = !legal;
            okButton.title = legal ? "" : tr(`${DIALOG}.plotIllegal`, "Illegal order -- exceeds this ship's thrust budget or turn cap");
          }
        };
        let thrust = 0;
        let turn = "0";
        const rebuild = () => {
          const t = `${thrust >= 0 ? "+" : ""}${thrust}`;
          const order = turn && turn !== "0" ? `${t},${turn}` : t;
          if (input) input.value = order;
          if (thrustVal) thrustVal.textContent = String(thrust);
          setLegal(redraw(order));
        };
        root?.querySelectorAll?.("[data-thrust]").forEach((btn: any) => {
          btn.addEventListener?.("click", () => {
            // Cap the spinner at the ship's thrust budget -- can't spin into an over-thrust order.
            thrust = Math.max(-maxThrust, Math.min(maxThrust, thrust + Number(btn.dataset.thrust)));
            rebuild();
          });
        });
        root?.querySelectorAll?.("[data-turn]").forEach((btn: any) => {
          btn.addEventListener?.("click", () => {
            turn = btn.dataset.turn;
            rebuild();
          });
        });
        // The raw input stays authoritative if the player types directly -- but an
        // illegal typed order still disables Plot.
        input?.addEventListener?.("input", (e: any) => setLegal(redraw(e?.target?.value ?? "")));
        setLegal(redraw("")); // initial "+0" is legal; sync the button state
      },
      ok: {
        label: tr(`${DIALOG}.plotOk`, "Plot"),
        callback: (_event: unknown, button: any) => button?.form?.elements?.order?.value ?? ""
      }
    });
    if (value === undefined) {
      // Cancelled: plot nothing (an empty order would record a "no change" plot).
      clearMovementPreview();
      return;
    }
    orderText = value;
  }

  clearMovementPreview();

  const path = resolveMovementPath(system, orderText);
  if (!path.legal) {
    notify("warn", "illegalOrder", `illegal order (${path.reason})`, { reason: path.reason });
    return;
  }
  // Store secretly; the token stays put until maneuvers are executed.
  await token.actor.setFlag?.(MODULE_ID, PLOTTED_ORDER_FLAG, orderText);
  notify("info", "plotted", `plotted "${orderText || "no change"}" (hidden until execute)`, { order: orderText || "no change" });
}

// --- Fire-phase turn order (initiative + strict alternation) ----------------

/** The Document the fire-phase state lives on: the active Combat, else the Scene. */
function firePhaseDoc(): FlagDocLike | undefined {
  return g().game?.combats?.active ?? g().canvas?.scene ?? undefined;
}

/** The stored fire-phase state, or undefined when no fire phase is running. */
function loadFireState(): FireSessionState | undefined {
  const state = firePhaseDoc()?.getFlag(MODULE_ID, FIRE_PHASE_FLAG);
  return state && typeof state === "object" ? (state as FireSessionState) : undefined;
}

/** True while a weapons-fire phase is running (the FIRE_PHASE_FLAG is present). */
function firePhaseActive(): boolean {
  return loadFireState() !== undefined;
}

/** The current mechanical phase, derived from the fire-phase indicator. */
export function currentPhase(): TurnPhase {
  return firePhaseActive() ? "fire" : "plot";
}

/**
 * Gate for the fire actions: true once the fire phase is open, else warns and
 * returns false so a plotted-but-not-yet-fought ship cannot free-fire during the
 * plot phase. (Once the phase is open the initiative/alternation check enforces
 * whose ship fires next -- this only stops firing before the phase exists.)
 */
function ensureFirePhase(): boolean {
  if (!firePhaseActive()) {
    notify("warn", "fireInFirePhase", `Fire happens in the fire phase -- mark ready to advance`);
    return false;
  }
  return true;
}

/** The engine's activation-order service, or undefined when absent. */
function roundsApi(): RoundsApiLike | undefined {
  return api()?.rounds;
}

/** The active fire order restored from state + freshly-gathered ships, or undefined. */
function activeFireOrder(): ActivationOrderLike | undefined {
  const state = loadFireState();
  const rounds = roundsApi();
  if (!state || !rounds) {
    return undefined;
  }
  return restoreFireOrder(rounds, collectFireShips(g().canvas?.tokens?.placeables ?? []), state);
}

/**
 * Advances the fire order after `shipId` has fired: activates it in the engine
 * order, then either saves the new state (announcing the next side) or clears the
 * phase when every ship has fired.
 */
async function advanceFireOrder(order: ActivationOrderLike, shipId: string): Promise<void> {
  const doc = firePhaseDoc();
  try {
    order.activate(shipId);
  } catch {
    return; // out-of-turn / already-fired: the enforcement check should prevent this
  }
  if (order.isComplete()) {
    await doc?.unsetFlag(MODULE_ID, FIRE_PHASE_FLAG);
  } else {
    await doc?.setFlag(MODULE_ID, FIRE_PHASE_FLAG, order.serialize());
  }
  // Announce the tracker to everyone (persistent card), not a GM-only toast.
  await announceFirePhase(order);
}

/** Posts the visible fire-phase tracker line as a chat card for all players. */
async function announceFirePhase(order: ActivationOrderLike): Promise<void> {
  const line = escapeHtml(firePhaseStatusLine(order));
  const label = tr(`${REPORT}.firePhaseLabel`, `Fire phase:`);
  await postReportCard({
    content: `<div class="ft-fire-report ft-phase-status"><p><strong>${label}</strong> ${line}</p></div>`
  });
}

/**
 * Phase-Status tool (GM): re-post the current fire-phase tracker on demand, so a
 * player who missed the announcement can see whose turn it is. No-op with a note
 * when no fire phase is running.
 */
export async function phaseStatusAction(): Promise<void> {
  const order = activeFireOrder();
  if (!order) {
    notify("info", "noFirePhase", `no fire phase is running (use Begin Fire Phase)`);
    return;
  }
  await announceFirePhase(order);
}

const MAX_INITIATIVE_REROLLS = 5;

/**
 * Begin-Fire-Phase action (GM): roll initiative (one die per side, re-rolling
 * ties), then open the ENGINE's activation order (default alternation) from the
 * winning side. State is persisted to a Document so it survives reload and syncs.
 */
export async function beginFirePhaseAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmFirePhase", `only the GM begins the fire phase`);
    return;
  }
  const services = api();
  const rounds = services?.rounds;
  if (!rounds) {
    notify("error", "noRounds", `the battleframe rounds service was not found`);
    return;
  }
  const ships = collectFireShips(g().canvas?.tokens?.placeables ?? []);
  const sides = [...new Set(ships.map((s) => s.sideId))];
  if (sides.length < 2) {
    notify("warn", "needTwoSides", `need ships on two sides (set one fleet Friendly, one Hostile)`);
    return;
  }

  // Roll off for initiative, re-rolling a tie.
  let firstSideId: string | null = null;
  for (let attempt = 0; attempt <= MAX_INITIATIVE_REROLLS && firstSideId === null; attempt += 1) {
    const rolls = [];
    for (const sideId of sides) {
      const roll = await services?.dice?.rollPool?.(1, requireRules().dieSize, {
        rulesetId: MODULE_ID,
        flavor: `initiative (side ${sideId})`
      });
      rolls.push({ sideId, roll: roll?.[0] ?? 0 });
    }
    firstSideId = determineInitiative(rolls);
  }
  if (firstSideId === null) {
    notify("warn", "initiativeTied", `initiative stayed tied -- try again`);
    return;
  }

  const order = createFireOrder(rounds, ships, firstSideId);
  await firePhaseDoc()?.setFlag(MODULE_ID, FIRE_PHASE_FLAG, order.serialize());
  await announceFirePhase(order);
}

/**
 * Execute-tool action (GM): reveal and run every ship's secretly-plotted order at
 * once -- update its velocity/course and trace its path on the canvas, then clear
 * the plotted-order flag. This is the simultaneous reveal: no ship moved during
 * plotting, so both players see all maneuvers happen together here.
 */
export async function executeManeuversAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmExecutes", `only the GM executes maneuvers`);
    return;
  }
  const tokens = g().canvas?.tokens?.placeables ?? [];
  let moved = 0;

  for (const token of tokens) {
    const actor = token?.actor;
    if (typeof actor?.type !== "string" || !actor.type.endsWith(SHIP_ACTOR_TYPE)) {
      continue;
    }
    const orderText = actor.getFlag?.(MODULE_ID, PLOTTED_ORDER_FLAG);
    if (typeof orderText !== "string") {
      continue;
    }
    const path = resolveMovementPath(actor.system ?? {}, orderText);
    if (path.legal) {
      // A velocity change is main-drive thrust; course changes alone are not.
      if (path.velocity !== (actor.system?.velocity ?? 0)) {
        await actor.setFlag?.(MODULE_ID, THRUSTED_THIS_TURN_FLAG, true);
      }
      await actor.update({ "system.velocity": path.velocity, "system.course": path.course });
      await executeMovementPath(token, path);
      moved += 1;
    }
    await actor.unsetFlag?.(MODULE_ID, PLOTTED_ORDER_FLAG);
  }

  clearMovementPreview();
  notify("info", "executed", `executed ${moved} maneuver(s)`, { n: moved });
}

/**
 * New-turn action (GM): clears any leftover secretly-plotted orders and ends the
 * fire phase, so the next turn starts clean. (Movement/damage persist -- this
 * only resets the per-turn plotting + fire-order bookkeeping.)
 */
export async function newTurnAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmNewTurn", `only the GM starts a new turn`);
    return;
  }
  const { cleared, missilesFlown } = await advanceTurnCore();
  notify(
    "info",
    missilesFlown > 0 ? "newTurnMissiles" : "newTurn",
    `new turn -- cleared ${cleared} plot(s), ended the fire phase${missilesFlown > 0 ? `, flew ${missilesFlown} missile(s)` : ""}`,
    { cleared, missiles: missilesFlown }
  );
}

/**
 * Ready tool (every player): toggle "ready to advance". When all players are
 * ready the engine runs a settable countdown and then advances the turn
 * (`advanceTurnCore`) with no GM needed. Un-readying cancels the countdown.
 */
export async function readyAction(): Promise<void> {
  const advance = (g().game as any)?.battleframe?.advance;
  if (!advance?.toggleReady) {
    notify("warn", "noAdvance", `the battleframe advance service was not found`);
    return;
  }

  // Only prompt when BECOMING ready (un-readying never nags). If any of the
  // player's ships still owe an action this phase, confirm before readying so a
  // premature Ready doesn't advance the turn past an un-plotted / un-fired ship.
  const becomingReady = !advance.isReady?.();
  if (becomingReady) {
    const pending = pendingShips(currentPhase(), ownedShipStates());
    if (pending.length > 0 && !(await confirmReadyAnyway(pending))) {
      return;
    }
  }

  await advance.toggleReady();
  const status = advance.status?.();
  const ready = status?.ready?.length ?? 0;
  const total = status?.participants?.length ?? 0;
  notify(
    "info",
    advance.isReady?.() ? "youAreReady" : "youAreNotReady",
    `you are ${advance.isReady?.() ? "READY" : "not ready"} (${ready}/${total} ready)`,
    { ready, total }
  );
}

/**
 * The current user's ships and their per-phase state (plotted / fired / held),
 * read off the live documents. "Owned" is Foundry's own ownership -- only ships
 * the acting user controls count toward their readiness. `fired` reads the active
 * fire order's activated-token set; `held` reads the Hold/Done flag.
 */
function ownedShipStates(): OwnedShipState[] {
  const firedIds = new Set(loadFireState()?.activatedIds ?? []);
  const states: OwnedShipState[] = [];
  for (const token of g().canvas?.tokens?.placeables ?? []) {
    const actor = token?.actor;
    if (typeof actor?.type !== "string" || !actor.type.endsWith(SHIP_ACTOR_TYPE)) {
      continue;
    }
    if (actor.isOwner !== true) {
      continue;
    }
    states.push({
      name: token?.name ?? actor?.name ?? "Ship",
      plotted: actor.getFlag?.(MODULE_ID, PLOTTED_ORDER_FLAG) !== undefined,
      fired: !!token?.id && firedIds.has(token.id),
      held: !!actor.getFlag?.(MODULE_ID, HELD_FLAG),
      system: actor.system ?? {}
    });
  }
  return states;
}

/**
 * Confirms a premature Ready via a DialogV2, listing each still-pending ship with
 * its available actions ("RNS Lion &mdash; not plotted &middot; Fire, Nova"). Returns
 * true to proceed (Ready anyway / no dialog available), false to cancel.
 */
async function confirmReadyAnyway(pending: readonly PendingShip[]): Promise<boolean> {
  const dialog = g().foundry?.applications?.api?.DialogV2 as any;
  const reason = currentPhase() === "plot" ? tr(`${DIALOG}.readyNotPlotted`, "not plotted") : tr(`${DIALOG}.readyNotFired`, "not fired");
  const items = pending
    .map((p) => {
      const labels = pendingActionLabels(p.actions);
      const suffix = labels.length > 0 ? ` &middot; ${escapeHtml(labels.join(", "))}` : "";
      return `<li><strong>${escapeHtml(p.name)}</strong> &mdash; ${reason}${suffix}</li>`;
    })
    .join("");
  if (!dialog?.confirm) {
    return true; // no dialog (tests / early boot): don't block the ready toggle
  }
  return !!(await dialog.confirm({
    window: { title: tr(`${DIALOG}.readyTitle`, "Full Thrust: Ready to advance?") },
    content: `<p>${tr(`${DIALOG}.readyPending`, "These ships still have actions this phase:")}</p><ul class="ft-pending">${items}</ul>`,
    yes: { label: tr(`${DIALOG}.readyYes`, "Ready anyway") },
    no: { label: tr(`${DIALOG}.readyNo`, "Cancel"), default: true }
  }));
}

/**
 * Hold/Done token-HUD action: toggle the controlled ship's HELD flag. A held ship
 * is skipped by the premature-ready guard (the player has decided it acts no more
 * this phase); the flag clears automatically on the next phase transition.
 */
export async function holdShipAction(): Promise<void> {
  const token = controlledToken();
  const actor = token?.actor;
  if (!actor) {
    return;
  }
  if (actor.getFlag?.(MODULE_ID, HELD_FLAG)) {
    await actor.unsetFlag?.(MODULE_ID, HELD_FLAG);
    notify("info", "unheld", `${token?.name ?? "ship"} no longer held`, { name: token?.name ?? "ship" });
  } else {
    await actor.setFlag?.(MODULE_ID, HELD_FLAG, true);
    notify("info", "held", `${token?.name ?? "ship"} held (done this phase)`, { name: token?.name ?? "ship" });
  }
}

/** Whether the current user is marked ready (for the toggle button's state). */
function currentUserReady(): boolean {
  return !!(g().game as any)?.battleframe?.advance?.isReady?.();
}

/**
 * The turn-advance work, UNGATED: clear every ship's plotted order, end the fire
 * phase, and fly any in-flight missiles. This is what the player-driven ready
 * countdown runs (on the host client) as well as the GM's manual New Turn tool,
 * so a GM-less table advances the game itself. Registered as the engine's advance
 * callback via `game.battleframe.advance.registerAdvance`.
 */
export async function advanceTurnCore(): Promise<{ cleared: number; missilesFlown: number }> {
  const tokens = g().canvas?.tokens?.placeables ?? [];
  let cleared = 0;
  for (const token of tokens) {
    const actor = token?.actor;
    if (typeof actor?.type !== "string" || !actor.type.endsWith(SHIP_ACTOR_TYPE)) {
      continue;
    }
    if (actor.getFlag?.(MODULE_ID, PLOTTED_ORDER_FLAG) !== undefined) {
      await actor.unsetFlag?.(MODULE_ID, PLOTTED_ORDER_FLAG);
      cleared += 1;
    }
    for (const perTurnFlag of [THRUSTED_THIS_TURN_FLAG, RECOVERED_THIS_TURN_FLAG]) {
      if (actor.getFlag?.(MODULE_ID, perTurnFlag) !== undefined) {
        await actor.unsetFlag?.(MODULE_ID, perTurnFlag);
      }
    }
  }
  await sweepFighterEndurancePhase(tokens);
  await firePhaseDoc()?.unsetFlag(MODULE_ID, FIRE_PHASE_FLAG);
  clearMovementPreview();
  const missilesFlown = loadMissiles().length;
  if (missilesFlown > 0) {
    await advanceMissilesCore();
  }
  return { cleared, missilesFlown };
}

/** Runs the end-of-turn endurance sweep over the scene's fighter groups and reports it. */
async function sweepFighterEndurancePhase(tokens: readonly any[]): Promise<void> {
  const groups = tokens
    .map((token) => token?.actor)
    .filter((actor) => typeof actor?.type === "string" && actor.type.endsWith(FIGHTER_GROUP_ACTOR_TYPE)) as EnduranceGroupActor[];
  if (groups.length === 0) {
    return;
  }
  const results = await sweepFighterEndurance(groups, {
    lossRule: !!(g().game as any)?.settings?.get?.(MODULE_ID, "fighterLossRule")
  });
  if (results.length > 0) {
    await postReportCard({ content: buildEnduranceReportHtml(results) });
  }
}

/** Clears every ship's HELD ("done") flag -- run on each phase transition so each
 * new phase starts with a clean slate for the premature-ready guard. */
async function clearHeldFlags(): Promise<void> {
  for (const token of g().canvas?.tokens?.placeables ?? []) {
    const actor = token?.actor;
    if (typeof actor?.type !== "string" || !actor.type.endsWith(SHIP_ACTOR_TYPE)) {
      continue;
    }
    if (actor.getFlag?.(MODULE_ID, HELD_FLAG) !== undefined) {
      await actor.unsetFlag?.(MODULE_ID, HELD_FLAG);
    }
  }
}

/**
 * Phase-aware turn advance: the GM-less ready/advance callback that walks the turn
 * one phase at a time instead of jumping straight to end-of-turn cleanup. Derives
 * the phase from the fire-phase indicator:
 *
 * - PLOT phase (no fire phase running) -> reveal + move every plotted ship
 *   (`executeManeuversAction`) then open the fire phase with initiative
 *   (`beginFirePhaseAction`). Plots are NOT cleared here -- they were consumed by
 *   the execute step.
 * - FIRE phase (fire phase running) -> end the turn (`advanceTurnCore`: clear
 *   plots, close the fire phase, fly missiles), returning to plotting.
 *
 * HELD flags clear on every transition. Runs on the advance HOST (a GM, directly
 * or via socketlib delegation), so the GM-only steps' checks pass. The manual
 * Execute / Begin-fire-phase / New-turn scene tools stay as overrides.
 */
export async function advancePhaseCore(): Promise<{ message: string; level: "info" | "warn" | "error" }> {
  const action = nextPhaseAction(firePhaseActive());
  if (action === "execute-then-fire") {
    await executeManeuversAction();
    await beginFirePhaseAction();
  } else {
    await advanceTurnCore();
  }
  await clearHeldFlags();
  if (action === "execute-then-fire" && !firePhaseActive()) {
    // beginFirePhaseAction returned early (one side only, tied initiative, no rounds service):
    // say so rather than announcing a fire phase that never opened.
    return {
      message: tr(
        `${MODULE_ID}.notify.phaseFireNotOpened`,
        "Ships have moved, but the fire phase could not begin. Fix what the warning says, then use Begin Fire Phase."
      ),
      level: "warn"
    };
  }
  // The phase it moved to, for every player: a delegated advance's own toasts reach
  // only the GM it ran on. The results themselves are chat cards, which all see.
  return action === "execute-then-fire"
    ? { message: tr(`${MODULE_ID}.notify.phaseFire`, "Ships have moved: the fire phase begins."), level: "info" }
    : { message: tr(`${MODULE_ID}.notify.phaseNewTurn`, "The turn is over: plot the next turn's orders."), level: "info" };
}

/**
 * New-Battle tool (GM): a full reset — after a confirm, restores every ship's
 * damage (hull/armour/systems/weapons) and clears defeated, then wipes the
 * transient battle state (plots, fire phase, in-flight missiles). For starting a
 * fresh engagement with the same fleets without re-importing.
 */
export async function newBattleAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmNewBattle", `only the GM resets the battle`);
    return;
  }
  const confirm = g().foundry?.applications?.api?.DialogV2 as any;
  if (confirm?.confirm) {
    const ok = await confirm.confirm({
      window: { title: tr(`${DIALOG}.newBattleTitle`, "Full Thrust: New Battle") },
      content: `<p>${tr(`${DIALOG}.newBattleConfirm`, "Restore ALL ships to undamaged and clear plots, the fire phase, and in-flight missiles?")}</p>`
    });
    if (!ok) {
      return;
    }
  }
  const defeatedId = (g() as any).CONFIG?.specialStatusEffects?.DEFEATED ?? "dead";
  const tokens = g().canvas?.tokens?.placeables ?? [];
  let ships = 0;
  for (const token of tokens) {
    const actor = token?.actor;
    if (typeof actor?.type !== "string" || !actor.type.endsWith(SHIP_ACTOR_TYPE)) {
      continue;
    }
    const weapons = ((actor.system?.weapons ?? []) as any[]).map((w) => ({ ...w, destroyed: false, spent: false }));
    await actor.update({
      "system.hull.damage": 0,
      "system.armour.damage": 0,
      "system.driveHits": 0,
      "system.fcsLost": 0,
      "system.screensLost": 0,
      "system.pdsLost": 0,
      "system.weapons": weapons
    });
    // A new battle also drops the per-battle flags (a charged Wave Gun, a held or thrusting ship).
    for (const flag of [PLOTTED_ORDER_FLAG, WAVE_GUN_CHARGE_FLAG, HELD_FLAG, THRUSTED_THIS_TURN_FLAG, RECOVERED_THIS_TURN_FLAG]) {
      if (actor.getFlag?.(MODULE_ID, flag) !== undefined) {
        await actor.unsetFlag?.(MODULE_ID, flag);
      }
    }
    await actor.toggleStatusEffect?.(defeatedId, { active: false });
    await syncShipStatuses({
      token,
      system: actor.system,
      update: (d: Record<string, unknown>) => actor.update(d),
      toggleStatusEffect: (id: string, o: { active: boolean }) => actor.toggleStatusEffect(id, o)
    } as any);
    ships += 1;
  }
  await firePhaseDoc()?.unsetFlag(MODULE_ID, FIRE_PHASE_FLAG);
  await saveMissiles([]);
  clearMovementPreview();
  notify("info", "newBattle", `new battle -- reset ${ships} ship(s); cleared plots, fire phase, missiles`, { n: ships });
}

/**
 * Damage-control action (GM, end of turn): each ship's Damage Control Parties
 * roll (the top face repairs a system); repairs restore knocked-out systems in priority
 * order. Reads `damageControl` (party count) off each ship.
 */
export async function damageControlAction(): Promise<void> {
  if (!isGM()) {
    notify("warn", "gmDamageControl", `only the GM runs damage control`);
    return;
  }
  const services = api();
  const tokens = g().canvas?.tokens?.placeables ?? [];
  let repairedShips = 0;

  for (const token of tokens) {
    const actor = token?.actor;
    if (typeof actor?.type !== "string" || !actor.type.endsWith(SHIP_ACTOR_TYPE)) {
      continue;
    }
    const parties = (actor.system?.damageControl as number | undefined) ?? 0;
    if (parties < 1) {
      continue;
    }
    const faces = (await services?.dice?.rollPool?.(parties, requireRules().dieSize, {
      rulesetId: MODULE_ID,
      flavor: `damage control (${token?.name ?? "ship"})`
    })) ?? [];
    const repairs = damageControlRepairs(faces);
    if (repairs > 0) {
      await actor.update(resolveDamageControl(actor.system ?? {}, repairs));
      await syncShipStatuses(actor);
      repairedShips += 1;
    }
  }

  notify("info", "damageControl", `damage control repaired systems on ${repairedShips} ship(s)`, { n: repairedShips });
}

/**
 * Import-tool action: the player pastes their own fleet JSON and it becomes ship
 * Actors they own. Bring-your-own-data -- we ship no fleet lists. Actor creation
 * is gated by Foundry's "Create New Actors" world permission; if the player
 * lacks it, we say so rather than failing silently (the GM enables it or imports
 * for them).
 */
export async function importFleetAction(): Promise<void> {
  const dialog = g().foundry?.applications?.api?.DialogV2;
  let json = "";
  if (dialog?.prompt) {
    json = (await promptOrCancel<string>(dialog as any, {
      window: { title: tr(`${DIALOG}.importTitle`, "Full Thrust: Import Fleet") },
      content:
        `<p>${tr(`${DIALOG}.importPaste`, "Paste your fleet JSON (an object with a <code>ships</code> array):")}</p>` +
        `<textarea name="fleet" rows="14" style="width:100%"></textarea>`,
      ok: {
        label: tr(`${DIALOG}.importOk`, "Import"),
        callback: (_event: unknown, button: any) => button?.form?.elements?.fleet?.value ?? ""
      }
    })) ?? "";
  }
  if (!json.trim()) {
    return;
  }

  const { ships, errors } = parseFleet(json);
  for (const error of errors) {
    notify("warn", "importError", `${error}`, { error });
  }
  if (ships.length === 0) {
    notify("warn", "noShipsImported", `no ships imported`);
    return;
  }

  // Owned by the importing player, so only they (and the GM) can read it.
  const userId = g().game?.user?.id;
  const toCreate = ships.map((ship) =>
    userId ? { ...ship, ownership: { [userId]: 3 } } : ship
  );

  const actorClass = g().Actor;
  if (!actorClass?.createDocuments) {
    notify("error", "noActorCreate", `cannot create actors in this context`);
    return;
  }
  try {
    await actorClass.createDocuments(toCreate);
    notify("info", "imported", `imported ${ships.length} ship(s)`, { n: ships.length });
  } catch {
    notify(
      "error",
      "importNoPermission",
      `could not create the ships -- ask your GM to enable "Create New Actors" ` +
        `for players, or to import the fleet for you`
    );
  }
}

/** Course heading as a token rotation angle (degrees, clockwise from up). */
function courseRotation(course: number): number {
  return (course % requireRules().courses) * requireRules().coursePointDegrees;
}

/** A canvas waypoint: pixel position + the token rotation (heading) at that point. */
export interface MovementWaypoint {
  x: number;
  y: number;
  rotation: number;
}

/**
 * The two canvas waypoints of a plotted path: pivot-to-mid then pivot-to-final.
 * `start` is the token's current pixel position; `scale` is px-per-mu. The ship
 * faces its heading throughout (rotation == course at each leg). Pure so the
 * geometry is unit-tested independently of how the move is executed.
 */
export function movementWaypoints(
  start: { x: number; y: number },
  path: MovementPath,
  scale: number
): [MovementWaypoint, MovementWaypoint] {
  return [
    { x: start.x + path.waypoint.dx * scale, y: start.y + path.waypoint.dy * scale, rotation: courseRotation(path.midCourse) },
    { x: start.x + path.end.dx * scale, y: start.y + path.end.dy * scale, rotation: courseRotation(path.course) }
  ];
}

/**
 * Traces the ship's cinematic pivot-move-pivot-move path on the canvas.
 *
 * v14's `TokenDocument#move` takes the whole waypoint path in one call and
 * resolves only when the entire animation finishes (region/interruption-aware) --
 * so we hand it both legs at once instead of hand-walking the path with sequential
 * `update`s. Ships fly through open space, so we move unconstrained
 * (`ignoreWalls`/`ignoreCost`) and set the rotation explicitly per leg
 * (`autoRotate: false`, since facing == heading, not direction of travel).
 *
 * The pre-v14 sequential-`update` path stays as a fallback: used when `move` is
 * absent (older Foundry / unit tests) or if a native call throws, so a
 * signature/behaviour drift degrades to the proven animation rather than breaking
 * movement.
 */
async function executeMovementPath(token: any, path: MovementPath): Promise<void> {
  const doc = token?.document;
  if (!doc) {
    return;
  }
  const grid = doc.parent?.grid ?? g().canvas?.scene?.grid;
  const scale = pixelsPerMu(grid);
  const [mid, end] = movementWaypoints({ x: doc.x ?? 0, y: doc.y ?? 0 }, path, scale);

  if (typeof doc.move === "function") {
    try {
      // One native multi-waypoint move: animates the full curved path, resolves when done.
      await doc.move([mid, end], {
        autoRotate: false,
        constrainOptions: { ignoreWalls: true, ignoreCost: true }
      });
      return;
    } catch (error) {
      console.warn(`${MODULE_ID} | TokenDocument#move failed; falling back to sequential updates`, error);
    }
  }

  if (!doc.update) {
    return;
  }
  // Fallback: two sequential updates so Foundry animates each leg (pivot then move).
  await doc.update({ x: mid.x, y: mid.y, rotation: mid.rotation });
  await doc.update({ x: end.x, y: end.y, rotation: end.rotation });
}

/** Adds the Full Thrust scene control, tolerating both payload shapes. */
export function addSceneControl(controls: unknown): void {
  const gm = isGM();
  // ---------------------------------------------------------------------------
  // Ordering (discoverability): the everyday turn-loop tools take the low `order`
  // band (N-N) so they sit at the TOP of the toolbar where a new player looks --
  // Plot + Fire stay prominent here (they also live on the token HUD). The
  // specialist per-weapon / per-mode tools take order 20+ so they recede below.
  // The `scene-tool-order.test.ts` invariant enforces core-before-niche.
  // ---------------------------------------------------------------------------

  // --- Core turn-loop tools (top of the toolbar) ---
  // Ready-to-advance toggle: when all players are ready, the turn advances on a
  // countdown -- no GM needed. Every player.
  const readyTool = {
    name: "full-thrust-ready",
    title: "battleframe-full-thrust.controls.ready",
    icon: "fas fa-hourglass-half",
    toggle: true,
    active: currentUserReady(),
    visible: true,
    order: 0,
    onChange: () => runGuarded(readyAction),
  };
  // Begin the fire phase: roll initiative, then ships fire in strict alternation.
  const initiativeTool = {
    name: "full-thrust-initiative",
    title: "battleframe-full-thrust.controls.initiative",
    icon: "fas fa-dice",
    button: true,
    visible: gm,
    order: 1,
    onClick: () => runGuarded(beginFirePhaseAction),
  };
  // Re-post the current fire-phase tracker (whose side fires next) -- GM only.
  const phaseStatusTool = {
    name: "full-thrust-phase-status",
    title: "battleframe-full-thrust.controls.phaseStatus",
    icon: "fas fa-list-ol",
    button: true,
    visible: gm,
    order: 2,
    onClick: () => runGuarded(phaseStatusAction),
  };
  const plotTool = {
    name: "full-thrust-plot",
    title: "battleframe-full-thrust.controls.plot",
    icon: "fas fa-route",
    button: true,
    visible: true,
    order: 3,
    onClick: () => runGuarded(plotAction),
  };
  // Execute reveals every ship's secretly-plotted move at once -- GM only.
  const executeTool = {
    name: "full-thrust-execute",
    title: "battleframe-full-thrust.controls.execute",
    icon: "fas fa-play",
    button: true,
    visible: gm,
    order: 4,
    onClick: () => runGuarded(executeManeuversAction),
  };
  const fireTool = {
    name: "full-thrust-fire",
    title: "battleframe-full-thrust.controls.fire",
    icon: "fas fa-crosshairs",
    button: true,
    visible: gm,
    order: 5,
    onClick: () => runGuarded(fireAction),
  };
  // End the controlled ship's fire activation without beams (needle/salvo/spinal-only
  // ships) and pass the turn to the next side -- GM only, like Fire.
  const doneFiringTool = {
    name: "full-thrust-done-firing",
    title: "battleframe-full-thrust.controls.doneFiring",
    icon: "fas fa-hand",
    button: true,
    visible: gm,
    order: 6,
    onClick: () => runGuarded(doneFiringAction),
  };
  // Start a fresh turn: clear leftover plots + end the fire phase -- GM only.
  const newTurnTool = {
    name: "full-thrust-new-turn",
    title: "battleframe-full-thrust.controls.newTurn",
    icon: "fas fa-forward",
    button: true,
    visible: gm,
    order: 7,
    onClick: () => runGuarded(newTurnAction),
  };
  // Full reset: restore all ships + clear plots/fire phase/missiles -- GM only.
  const newBattleTool = {
    name: "full-thrust-new-battle",
    title: "battleframe-full-thrust.controls.newBattle",
    icon: "fas fa-arrows-rotate",
    button: true,
    visible: gm,
    order: 8,
    onClick: () => runGuarded(newBattleAction),
  };
  // Import a fleet from JSON -- any player (subject to Foundry's create-actor perm).
  const importTool = {
    name: "full-thrust-import",
    title: "battleframe-full-thrust.controls.import",
    icon: "fas fa-file-import",
    button: true,
    visible: true,
    order: 9,
    onClick: () => runGuarded(importFleetAction),
  };

  // --- Niche per-weapon / per-mode tools (recede below the core, order 20+) ---
  // Pre-fire targeting check: which weapons bear + their range band -- any player
  // (it only reads their own ship's reach; the card is whispered to them).
  const targetingTool = {
    name: "full-thrust-targeting",
    title: "battleframe-full-thrust.controls.targeting",
    icon: "fas fa-bullseye",
    button: true,
    visible: true,
    order: 20,
    onClick: () => runGuarded(checkTargetingAction),
  };
  // Multi-FCS split fire: divide weapons across every targeted ship -- GM only.
  const splitFireTool = {
    name: "full-thrust-split-fire",
    title: "battleframe-full-thrust.controls.splitFire",
    icon: "fas fa-arrows-split-up-and-left",
    button: true,
    visible: gm,
    order: 21,
    onClick: () => runGuarded(splitFireAction),
  };
  // Toggle the fire-arc ring overlay on ship tokens -- any player.
  const arcsTool = {
    name: "full-thrust-arcs",
    title: "battleframe-full-thrust.controls.arcs",
    icon: "fas fa-compass-drafting",
    button: true,
    visible: true,
    order: 22,
    onClick: () => runGuarded(toggleArcsAction),
  };
  const needleTool = {
    name: "full-thrust-needle",
    title: "battleframe-full-thrust.controls.needle",
    icon: "fas fa-syringe",
    button: true,
    visible: gm,
    order: 23,
    onClick: () => runGuarded(needleAction),
  };
  const salvoTool = {
    name: "full-thrust-salvo",
    title: "battleframe-full-thrust.controls.salvo",
    icon: "fas fa-meteor",
    button: true,
    visible: gm,
    order: 24,
    onClick: () => runGuarded(salvoAction),
  };
  // Launch an independent missile forward from the controlled ship -- GM only.
  const launchMissileTool = {
    name: "full-thrust-launch-missile",
    title: "battleframe-full-thrust.controls.launchMissile",
    icon: "fas fa-rocket",
    button: true,
    visible: gm,
    order: 25,
    onClick: () => runGuarded(launchMissileAction),
  };
  // Run the missile phase: advance every missile, resolve strikes -- GM only.
  const advanceMissilesTool = {
    name: "full-thrust-advance-missiles",
    title: "battleframe-full-thrust.controls.advanceMissiles",
    icon: "fas fa-forward-fast",
    button: true,
    visible: gm,
    order: 26,
    onClick: () => runGuarded(advanceMissilesAction),
  };
  // Spinal-mount mega-weapons (direct-target) -- GM only.
  const novaCannonTool = {
    name: "full-thrust-nova-cannon",
    title: "battleframe-full-thrust.controls.novaCannon",
    icon: "fas fa-sun",
    button: true,
    visible: gm,
    order: 27,
    onClick: () => runGuarded(fireNovaCannonAction),
  };
  const chargeWaveGunTool = {
    name: "full-thrust-charge-wave-gun",
    title: "battleframe-full-thrust.controls.chargeWaveGun",
    icon: "fas fa-bolt",
    button: true,
    visible: gm,
    order: 28,
    onClick: () => runGuarded(chargeWaveGunAction),
  };
  const waveGunTool = {
    name: "full-thrust-wave-gun",
    title: "battleframe-full-thrust.controls.waveGun",
    icon: "fas fa-water",
    button: true,
    visible: gm,
    order: 29,
    onClick: () => runGuarded(fireWaveGunAction),
  };
  // Carrier ops: launch / recover fighter groups -- GM only.
  const launchFightersTool = {
    name: "full-thrust-launch-fighters",
    title: "battleframe-full-thrust.controls.launchFighters",
    icon: "fas fa-plane-departure",
    button: true,
    visible: gm,
    order: 30,
    onClick: () => runGuarded(launchFightersAction),
  };
  const recoverFightersTool = {
    name: "full-thrust-recover-fighters",
    title: "battleframe-full-thrust.controls.recoverFighters",
    icon: "fas fa-plane-arrival",
    button: true,
    visible: gm,
    order: 31,
    onClick: () => runGuarded(recoverFightersAction),
  };
  // Move the controlled fighter group toward the targeted ship -- any player.
  const fighterMoveTool = {
    name: "full-thrust-fighter-move",
    title: "battleframe-full-thrust.controls.fighterMove",
    icon: "fas fa-jet-fighter",
    button: true,
    visible: true,
    order: 32,
    onClick: () => runGuarded(fighterMoveAction),
  };
  // Vector-mode movement (optional) -- the ship's owner.
  const vectorMoveTool = {
    name: "full-thrust-vector-move",
    title: "battleframe-full-thrust.controls.vectorMove",
    icon: "fas fa-arrows-up-down-left-right",
    button: true,
    visible: true,
    order: 33,
    onClick: () => runGuarded(vectorMoveAction),
  };
  // End-of-turn damage control repair -- GM only.
  const damageControlTool = {
    name: "full-thrust-damage-control",
    title: "battleframe-full-thrust.controls.damageControl",
    icon: "fas fa-wrench",
    button: true,
    visible: gm,
    order: 34,
    onClick: () => runGuarded(damageControlAction),
  };

  const control = {
    name: MODULE_ID,
    title: "battleframe-full-thrust.controls.title",
    icon: "fas fa-rocket",
    layer: "tokens",
    visible: true,
    order: 0,
    activeTool: plotTool.name,
    tools: {} as Record<string, unknown> | unknown[]
  };

  const tools = [readyTool, initiativeTool, phaseStatusTool, fireTool, doneFiringTool, splitFireTool, arcsTool, targetingTool, needleTool, salvoTool, launchMissileTool, advanceMissilesTool, novaCannonTool, chargeWaveGunTool, waveGunTool, launchFightersTool, recoverFightersTool, fighterMoveTool, vectorMoveTool, plotTool, executeTool, damageControlTool, newTurnTool, newBattleTool, importTool];
  if (Array.isArray(controls)) {
    control.tools = tools;
    controls.push(control);
    return;
  }
  if (controls && typeof controls === "object") {
    control.tools = Object.fromEntries(tools.map((t) => [t.name, t]));
    (controls as Record<string, unknown>)[MODULE_ID] = control;
  }
}

/** Registers the scene control against Foundry's own hook. */
export function registerRoundControl(): void {
  const hooks = g().Hooks;
  if (!hooks?.on) {
    return;
  }
  hooks.on("getSceneControlButtons", (...args: unknown[]) => addSceneControl(args[0]));
}
