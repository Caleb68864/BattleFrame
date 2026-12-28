# Roadmap — Integrate with Foundry, stop reimplementing it

**Date:** 2026-07-18. **Method:** five scanning passes (combat/turns, data/documents,
UI/apps, geometry, effects/dice) across the vault's Foundry-API research, the engine,
and the three ruleset modules.

## Execution status (2026-07-18)

| Item | Status |
|---|---|
| **P0** round state on Combat doc | ✅ ALL THREE rulesets (Simple Skirmish, InCountry, GREATHELM) — round state on the Combat document, live-verified to survive a reload. GREATHELM also RESUMES an in-progress round (dice-pool session restored from the document) instead of re-rolling. |
| **P1** status effects | ✅ native `defeated`-on-threshold for ALL THREE rulesets — InCountry `suppressed`+`defeated`-on-wipe, Simple Skirmish `models==0`, GREATHELM at its damage limit/fled (all live-verified: the skull shows/clears on real actors + drops the unit from the P0 turn order). ✅ 2026-11-02, unverified live: InCountry declares a `modelsBar` resource (`{value,max}`, trackable) a token bar can bind to. ✅ 2026-11-16, unverified live: Simple Skirmish has a `startingModels` field (on the sheet, raised with `models` on create/update) and a derived trackable `modelsBar` (`{value: models, max: startingModels}`); existing units are migrated at `ready` by the GM. ⏸ InCountry `engaged/reaction/injury/stun`: unbuilt features whose rules are not in the repo; owner. |
| **P2** chat/dice | ✅ `dice.rollPool` — one Roll/one card per pool (live-verified). ✅ combat OUTCOMES → ChatMessage cards through the engine's `chat.postCard`. ✅ 2026-11-02, unverified live: InCountry's round-over card, which only toasted; Full Thrust cards carry a speaker; rolls post through `Roll#toMessage`, so the native per-die breakdown replaces the bespoke card. |
| **P3** non-gridless guard | ✅ done. |
| **P4** native swaps | ✅ generic-sheet form/submitOnChange/prose-mirror fixed. ✅ 2026-11-02, unverified live: `isNewerVersion`, pool-panel `actions` map, `DialogV2.confirm` for the reset, roll card retired for `toMessage`. ✖ `game.system.id` namespacing: dropped by the owner 2026-11-16 (won't do); reasons below. |

Items dated 2026-07-18 are committed, tested, and verified in the live world. Items dated 2026-11-02
are proved by unit tests only; no Foundry world was available to that session. Remaining ⏳ items are
documented follow-ups below.

Items dated 2026-11-16 are also proved by unit tests only; no Foundry world was available.

**P4 `game.system.id` namespacing, dropped by the owner 2026-11-16 (won't do).** The id is `"battleframe"` in
`system.json`, and nothing in the repo plans to change it, so `game.system.id` and `SYSTEM_ID` are the same string and
the swap changes no behaviour. It is also not contained: the `battleframe` flag scope is shared across
packages — Simple Skirmish, InCountry and Stargrunt II hardcode `FLAG_SCOPE = "battleframe"`, GREATHELM
calls `setFlag("battleframe", …)`, and the engine's combat reads the order those modules write. Every
module's `module.json` names the system id, and the i18n keys and template paths carry it too. Swapping
only the engine would split the namespace if the id ever did change. Worse, on a rename it would make the
system write to a new scope while the world's data sits under the old one, silently; the hardcoded
constant fails loudly instead, because Foundry rejects a flag scope that is not an active package (from knowledge of Foundry's source, not
a live check). The
recommendation is to drop the item.

**Found while doing P4, not on the original list:** GREATHELM's prompts and the core's orphan-conversion
prompt held `DialogV2.wait`/`confirm` as detached references. Foundry's statics read `this`, so the call
throws and each catch takes its default: the initiative winner is never asked, New Battle never resets,
the GM is never offered conversion. Mocks do not read `this`, so the suite could not see it. Fixed
2026-11-02. The claim about Foundry's statics is from knowledge of its source, not a live check.

## Bug hunt, 2026-11-21 (unit tests only; no Foundry world)

An audit of Simple Skirmish, InCountry and the engine. Fixed items cite their test; open items are
listed with the reason they were not fixed here.

**InCountry, fixed** (`packages/battleframe-incountry/tests/round-defects.test.ts`):
- ✅ An attack resolved, and its damage was saved, before the order checked the attacker could
  activate, so an already-activated or wiped unit on the active side could fire. It now asks
  `order.eligible` first.
- ✅ Units were keyed by actor id, so two unlinked tokens of one actor were a single unit. They are
  keyed by token id now. A round saved before this keyed by actor id will not restore; start a new one.
- ✅ A side with no models still rolled initiative, and Run Round kept opening rounds after one side
  held the field. Initiative is rolled by living sides only, and Run Round refuses once the
  module's own victory read is not "continue" (`controls.round.battleOver`).

**Simple Skirmish, fixed** (`packages/battleframe-simple-skirmish/tests/activation-defects.test.ts`):
- ✅ The same attack-before-check defect: an already-activated or destroyed unit could attack and
  its casualties were saved before the round refused it. It now checks `round.unactivated` first.
- ✅ The same actor-id keying: unlinked tokens of one actor were one unit. Keyed by token id now.
- ✅ The defeated status was only ever set. Restoring a unit's models on the sheet left the skull on.
  The unit data model's `_onUpdate` now re-syncs it when `models` changes, on the changing client only.

**Stargrunt II and GREATHELM, fixed:** ✅ 2026-11-21 the same actor-id unit keying; units and knights
are keyed by token id now (`packages/battleframe/tests/unit-keying.test.ts`, which covers all four
token-keyed rulesets). A GREATHELM or Stargrunt round saved before this will not resume; start a new one.

**Engine, fixed** (`packages/battleframe/tests/`):
- ✅ GM-less play through socketlib could not work for plain players. `system.json` had no
  `"socket": true`, which socketlib needs before it registers a system, and the ready toggle was
  always written straight to the GM-owned Combat/Scene. A player who does not own it now asks a
  connected GM to write it (`setReady`, keyed to socketlib's record of the caller). (`ready-advance.test.ts`)
- ✅ The orphan check never found an orphan. An actor whose module is disabled fails validation and
  is only in `invalidDocumentIds`, which holds ids; the check read them as documents. It now resolves
  each through `getInvalid`. (`orphan-check.test.ts`)
- ✅ Every document sheet in the monorepo (engine generic sheet and ten module sheets) had a fixed
  `id`, so two open sheets of one type shared an application and DOM id. Each now ends in Foundry's
  `{id}` placeholder. (`document-sheet-ids.test.ts`)
- ✅ The combat tracker override skipped the base class's `_prepareTrackerContext`, so `turns` (what
  core's tracker template renders) was never built. It now calls the base and reorders `turns` by the
  battleframe order. (`combat.test.ts`)
- ✅ The setup wizard dropped a refused primary selection's reasons, so "Make Primary" could fail with
  nothing on screen. It now warns with them. (`settings.test.ts`)

**Open, needs the owner:**
- ✅ **Switching the primary ruleset.** Decided by agent 2026-11-21 (owner may revisit): the GM's
  choice in the setup wizard replaces the current primary (`activateRuleset(id, { replacePrimary: true })`),
  as the wizard's own text promises; any other caller of the API is still refused a second primary.
  The saved choice (`activeRulesetId`) is re-activated at `ready` on every client
  (`restoreActiveRuleset`), so `getActiveRuleset()` no longer reads `null` after a reload; a saved
  id whose module is gone restores nothing. No data is changed. (`settings.test.ts`)
- **InCountry suppression never clears.** Nothing sets `system.suppressed` back to false, and the
  sheet checkbox and the token's status icon can disagree. When suppression ends is a rule.
- **InCountry `armorType` → `armorModifier`/`armorDice`.** Existing actors are not migrated and load
  with no armour. May be deliberate under `rules-content-audit.md`.
- ✅ **Neutral and secret tokens.** Decided by agent 2026-11-21 (owner may revisit): a Neutral token is
  on no side and by default takes no part in a round, in all five rulesets that read sides from
  disposition (Simple Skirmish, InCountry, Stargrunt II, GREATHELM, Dirtside II). The world setting
  "Neutral tokens" (`battleframe.neutralTokens`) set to "Fight as friendly" restores the old
  behaviour. Secret tokens still fight as hostile, unchanged. No data is touched.
  (`packages/battleframe/tests/neutral-token-sides.test.ts`)

**Open, not fixed here (no owner decision needed):**
- ✅ 2026-11-21 InCountry's unit sheet template (`tests/unit-sheet-i18n.test.ts`).
- ✅ 2026-11-21 the engine's orphan warning and conversion prompt, ready-advance toasts, countdown
  setting, and the ruleset-activation refusals the wizard shows (`tests/engine-i18n.test.ts`).
- ✅ 2026-11-21 both modules' dice-roll labels, the activation and initiative errors shown as
  toasts, InCountry's die-size error, and both registration-failure toasts (each package's
  `tests/i18n-errors-dice.test.ts`).
- ✅ 2026-11-21 the engine's activation-order errors (`rounds/activation.ts`,
  `tests/activation-i18n.test.ts`). The existing i18n tests only check that referenced keys exist.
  (Both modules' round cards and toasts: ✅ 2026-11-21, each package's `tests/localized-round.test.ts`.)
- ✅ 2026-11-21 **A delegated advance ran on the GM's canvas.** The engine now delegates only to a
  connected GM viewing the host's scene (`delegateTarget`, socketlib `executeAsUser`), and warns
  instead of advancing when none is. An advance callback may return `{ message, level }`, which the
  engine shows on every client (`executeForEveryone`); all six rulesets now return theirs (Dirtside II,
  Stargrunt II, Full Thrust and GREATHELM ✅ 2026-11-21, `advance-outcomes.test.ts`). Full Thrust
  returns the phase it moved to; its results are chat cards already. GREATHELM returns refusals and
  failures; messages from inside its round still toast where the round runs.
  (`ready-advance.test.ts`, the modules' round tests.)
- ✔ **GREATHELM's dice-pool panel opens on the client that runs the advance.** Decided by agent
  2026-11-21 (owner may revisit): not a defect, left as is. The panel is GM-only by design
  (`PoolPanel.canUserAccess()` is `isGM()`, checked again on every spend, pinned by
  `tests/pool-panel.test.ts`), and a spend writes the round onto the Combat and wounds onto knights,
  which a plain player may not. A ready-driven advance is delegated to a GM on the players' scene,
  so the panel opens for the GM who runs the round, which is where it can be used. Opening it for
  each player would show them a panel whose clicks are refused. A read-only per-player view of the
  pool would be a new feature, not a fix.
- ✅ 2026-11-21 **Modules created their Combat inactive.** Decided by agent 2026-11-21 (owner may
  revisit): treated as a bug, not a design choice. An inactive combat is neither `game.combat` nor
  `combats.active`, so every module's `getOrCreateCombat` missed it and created another each round,
  and the engine's ready flags (on `combats.active`) sat elsewhere. Simple Skirmish, InCountry,
  Dirtside II and Stargrunt II now call `combat.activate()` on the combat they create, as Foundry's
  own "create encounter" does. Reversible; existing combats are untouched. (`module-combat-active.test.ts`
  and the two modules' round tests.)
- ✅ 2026-11-21 **Simple Skirmish's and GREATHELM's scene controls** opened on the GM-only Run Round
  button (hidden from players; its `onChange` runs a round). Both open on the Ready toggle now, like
  InCountry, Stargrunt II and Dirtside II; Full Thrust keeps its deliberate Plot default (visible,
  `onClick` only). (`scene-control-active-tool.test.ts`)

## Executive summary

The concern — "are we recreating Foundry instead of building on it?" — is **valid but
specifically located.** Most of the stack is already correctly built *on* Foundry
(data models, sheets, line-of-sight, dice pipeline, registration, geometry additions
Foundry genuinely lacks). Three real integration gaps remain, and they cluster around
one theme: **game state that Foundry would persist, sync, and display for us, we
instead hold in private JavaScript and never surface.**

1. **Live round/turn STATE lives in module JS variables** (`let activeRound`), not on
   Foundry's `Combat` document — even though the engine already registered the correct
   seam (`BattleframeCombat` + a custom tracker), which the modules then bypass. A GM
   refresh wipes the round; players and co-GMs see nothing; the tracker renders empty.
2. **No battlefield state is visible on any token.** `CONFIG.statusEffects` is used
   nowhere; suppression/removal/engaged/injury are invisible `system` booleans. A
   removed knight is indistinguishable from a live one.
3. **Game results and dice pools don't use Foundry's ChatMessage/Roll rendering.**
   Outcomes go to GM-only toasts; a 5-die pool posts ~6 chat messages + 6 animations.

Everything else is already idiomatic, or a small mechanical native-swap. The vault's
own verdict frames P0 exactly: *"the turn-order model is replaceable; the storage is
not."*

---

## Prioritized roadmap

### P0 — Move round/turn state onto the `Combat` document  *(combat + data passes both ranked this #1)*
A GM refresh mid-battle **wipes the round** (order, who has activated); no second GM or
player sees it; and the registered `BattleframeCombat` + custom tracker render an
**empty list** because nothing ever creates `Combatant`s.

- At round start ensure a `Combat` exists and populate `Combatant`s from the canvas
  tokens (replacing `gatherUnitsFromCanvas`).
- Store the activation order on `combat.flags.battleframe.order` (the engine's
  `getOrder`/`orderedCombatants` already read it), the turn pointer on the Combat doc,
  and per-unit `activated`/spent state on **Combatant flags**.
- Keep the activation *algorithm* (`createActivationOrder`, `weightedBagSelector`) — it
  becomes the body of a `BattleframeCombat.setupTurns`/`nextTurn` override (the Lancet
  shape the vault prescribes), not a standalone in-memory service.
- Retire the module-scoped `let activeRound` / `let activeUnits` globals.
- **Payoff:** reload survival, multiplayer sync + GM handoff, the native tracker renders
  real content, the orphaned engine seam becomes the driver.
- **Effort:** M/module (wiring, not new architecture). Start with Simple Skirmish / InX
  (plain globals) as the reference; fold GREATHELM's richer session onto the same spine.

### P1 — Make battlefield state visible via Foundry status effects  *(effects pass #1)*
Today the canvas is blind to the game. Register the **boolean/threshold** markers as
`CONFIG.statusEffects` and toggle via `token.toggleStatusEffect` / read via
`actor.statuses`, so state shows an icon on the token, syncs to every client, and
persists on the document:

- **suppressed** (InX), **engaged / reaction / injury / stun** (InX — mostly greenfield,
  build native from the start, no migration cost), **removed/fled** (GREATHELM — also set
  the Combatant **`defeated`** flag + skull overlay so it drops from the P0 turn order;
  a downed knight currently sits on the board identical to a live one).
- **Keep numeric counters as `NumberField`s** — momentum (0–3), damage (0–3),
  models/casualties are quantities, the wrong shape for a boolean condition — but fire
  the native `defeated` status on the **threshold** (damage == max, models == 0). Cheap
  add: bind model count to a token **resource bar** so casualties show as a depleting bar.
- **Effort:** M. **Payoff:** battlefield state finally visible + synced + persisted.
- **Depends on P0** for the tracker/`defeated` drop-from-order integration.

### P2 — Use Foundry's ChatMessage / Roll rendering  *(UI pass #1 + effects pass #4/#5)*
Three related "stop hand-rolling what Roll/ChatMessage give you" fixes:

- **Outcomes → chat cards.** Hits, casualties, suppression, victory currently go to
  `ui.notifications` — transient and **GM-only**. Post them as persistent `ChatMessage`
  cards with a `ChatMessage.getSpeaker` speaker (cards attribute to nobody today). Keep
  toasts only for GM-only *errors*. Shared helper in the engine's `dice/chat.ts`.
- **One Roll per pool.** InX rolls each pool die as a separate `1d10` Roll, so a 5-die
  attack posts ~6 chat messages and fires ~6 Dice-So-Nice animations. Roll `Nd10` once,
  read faces off `roll.dice[0].results`. One roll = one message, one animation.
- **Native breakdown.** Use `roll.toMessage()` / `roll.render()` for the standard
  expandable per-die tooltip instead of the bespoke flat card.
- **Effort:** M. **Payoff:** players see the game; chat stops spamming; native dice UI.

### P3 — Fail loud on non-gridless scenes  *(geometry pass #1)*
`measure`/`areas` assume gridless everywhere and never check `grid.type`; on a
square/hex scene they return plausible-but-wrong Euclidean numbers that silently
disagree with Foundry's ruler.

- Add a `grid.type === CONST.GRID_TYPES.GRIDLESS` assertion (a `NonGridlessSceneError`
  in the existing house style) to `measure.between` and `areas.contains`.
- **Effort:** S. Honors the deliberate gridless-only scope (square/hex backlogged with
  BattleTech). Delegating centre-to-centre to `canvas.grid.measurePath` is a defensible
  deferred follow-up; the guard is the actual correctness fix.

### P4 — Small native-swaps & latent-bug cleanups
- `rulesets/validate.ts`: replace hand-rolled `compareVersions` with
  `foundry.utils.isNewerVersion`.
- ~~Namespace settings/flags via `game.system.id` rather than the hardcoded `SYSTEM_ID`.~~ Dropped by the owner 2026-11-16.
- **generic-actor-sheet** has the *same* nested-form / missing-`submitOnChange` bug we
  just fixed on the ruleset sheets (its edits won't persist) + a V1-style editor `<div>`;
  set `submitOnChange: true` and use a `<prose-mirror>` element.
- `pool-panel._onRender` hand-wires `addEventListener`; convert die/knight clicks to the
  ApplicationV2 declarative `actions` map + `data-action` (the wizard + InX sheet already
  do this).
- `choice-prompts`: the reset confirm can use `DialogV2.confirm` (minor).
- `dice/chat.ts`: register the card template in the manifest `templates` instead of
  recompiling a Handlebars string per call (folds into P2).

---

## Correctly integrated — leave alone (reassurance)
Data models (`TypeDataModel` + `foundry.data.fields`, no `template.json`) · sheets &
namespaced registration · ruleset registry/API convention (dnd5e pattern) ·
line-of-sight (`ClockwiseSweepPolygon`) · base-model token dimensions · exact-arithmetic
AoE containment · base-to-base measurement · the `Roll`→`evaluate`→`ChatMessage`
pipeline & `rolls:[roll]` DSN attach · token mesh-tint for *ephemeral* highlights ·
`DialogV2` · `ui.notifications` (for errors) · scene controls · per-document
migration-version flags.

## Deliberate divergences to preserve (with rationale)
- **No numeric initiative / custom order** — Lancet precedent; the ordering *model* is
  replaceable (`turn-order-model-is-replaceable-but-storage-is-not`).
- **Bespoke pool-panel + custom tracker** — sanctioned by
  `combat-tracker-is-replaceable-via-config-ui-combat` (holds no rules state; a die-spend
  UI with no Foundry equivalent).
- **Base-to-base measurement & exact-arithmetic areas** — Foundry has no edge-to-edge
  measurement, and `Region#testPoint` is wrong for disc-shaped bases (validated by
  `spike-results-regions` on v14.363: a Region circle is a 63-vertex under-area polygon
  biased to exclude).
- **Token mesh-tint for highlights** — correct for *ephemeral, client-local* highlighting
  (`token-tinting-…`); persistent state must NOT use tint — that's what status icons are
  for (P1).
- **Numeric counters** (momentum/damage/models) stay `NumberField`s — quantities, not
  boolean conditions; only the *threshold event* goes native (P1).
- **Module-declared subtypes + registration API** — Foundry-supported, and now
  empirically confirmed live (module actors create, persist, tokenize).

---

## Suggested sequencing
P0 → P1 (depends on P0's Combatants/tracker) → P2 (independent; can interleave) →
P3 (independent, S) → P4 (hygiene, anytime). P0+P1 together are the substantive
"integrate with Foundry" arc — they move the game's live state onto documents and onto
the canvas. P2 makes it legible to players. P3/P4 are correctness and hygiene.

## Hardening, 2026-12-14

- ✅ **No test CI, and `npm ci` failed.** `package-lock.json` was missing the `battleframe-dirtside-ii` and
  `battleframe-stargrunt-ii` workspaces, so a clean install was impossible. Lockfile regenerated, and
  `.github/workflows/test.yml` now runs `npm ci`, `npm run typecheck` and `npm test` on every PR and push
  to `main` (local run: typecheck clean, 213 files, 1847 tests passed).
- Still open, needs a live Foundry v14 world: everything marked "unverified live" above. Not doable here.
- Still open, needs the owner's rules text: the Full Thrust gaps in `roadmap-full-thrust.md`.

## Bug hunt, 2026-12-14 (code reading plus unit runs; no Foundry world)

Four read-only passes (engine, Full Thrust, Dirtside II + Stargrunt II, GREATHELM + InCountry + Simple
Skirmish). No skipped or assertion-free tests anywhere. Paths are under `packages/`. "Queued" means it is in
the Luna spec queue for this run; the rest are open. None of these touches rules text.

**Queued (clear defects, unit-testable):**
- Q1 Full Thrust: an intercepted missile survives and flies again (`battleframe-full-thrust/src/ui/round-control.ts`
  `struck = report.attacked`; `combat/missile.ts` returns `attacked:false, intercepted:true`); the report card also
  tests `!attacked` before `intercepted`, so the "point defence destroyed it" text is unreachable.
- Q2 Full Thrust: fighter attacks use design `pds`, not `pds - pdsLost` (`combat/fire-fighters.ts`); missile and salvo use `remainingPds`.
- Q3 Full Thrust: salvo and needle pick the first launcher, then arc-check only it (`combat/salvo.ts`, `combat/needle.ts`);
  a later launcher that bears is ignored.
- Q4 Full Thrust: a grade missing from `variableHullGradePercent` gives a NaN hull (`ship/variable-hull.ts`, via `data/fleet-import.ts`).
- Q5 Full Thrust: actor name goes unescaped into a dialog (`ui/ownership-warning.ts`); names come from imported JSON.
- Q6 Engine: `restoreActivationOrder` throws when the saved first side has no units left (`battleframe/src/rounds/activation.ts`
  `orderedSides`); the round is then uncontrollable. Fall back to the first remaining side.
- Q7 GREATHELM: a malformed saved `turnPointer` (NaN, negative, string) bricks a resumed round (`battleframe-greathelm/src/round/session.ts`).
- Q8 GREATHELM: `nearestEnemy` and `findDefenderInBaseContact` do not skip removed knights (`ui/round-control.ts`); session.ts does.
- Q9 InCountry: `controlPointsFor` grants the losing-initiative bonus when `wonInitiative` is omitted (`round/command.ts`).
- Q10 Dirtside II: `advanceTurnCore` runs `turnEndUpdate` (clears activated/underFire) before `advanceRoundCore` may refuse with `inProgress`.

**Open, not queued (need a decision, a live check, or are larger):**
- Engine: a failed advance is swallowed by `performAdvance` after flags were cleared, so the table sticks with no message
  (`rounds/ready-advance.ts`); the ready flag can land on another scene than the player reads (`readyDoc()` per client);
  `convertOrphanToGeneric` counted an actor converted when it has no `update` (FIXED 2026-12-21: returns a boolean, only real updates count); `findOrphanedActors` may skip the very actors
  it targets if a disabled module's actor has no `type` (needs a live check, read `_source.type`); a random main-side draw
  may differ between display and click; undefined disposition is not treated as Neutral (copied `sideFromDisposition`);
  settings getters throw if read before registration.
- Full Thrust: end-of-turn cleanup (missile flight, fighter endurance, thrust and recovery flags) is skipped when the fire phase
  completes and Ready is pressed (`advanceFireOrder` unsets the flag; may be intended); `advancePhaseCore` reported
  "fire phase begins" when `beginFirePhaseAction` returned early (FIXED 2026-12-21, now warns); `validateAllocation` ignores aft fire (latent, no caller);
  a cancelled Plot dialog recorded an empty plot (FIXED 2026-12-21, as were cancelled Needle, Launch Missile and Vector Move dialogs, which fired, launched or moved the ship; cancel now does nothing; the Needle cancel is tested in `tests/fire-handlers.test.ts`, 2026-12-28); net-zero thrust does not set `thrustedThisTurn`; `rowBoundaries` looped on
  `rows: Infinity` (FIXED 2026-12-21: non-finite counts are one row); `kgunDamageForFace(cls, penFace ?? 0)` doubled damage when the pool returned no face (FIXED 2026-12-21, decided by agent: no penetration die means no hit; owner may revisit).
  `round-control.ts` (2564 lines) has no unit coverage of phase transitions.
- Dirtside II: command loss reads the post-update damage in `updateActor`, so it likely never fires live (needs `preUpdateActor`);
  fire, chit pot and status sync have no non-test caller (unfinished UI); a no-draw chit result reports "damaged" against
  armour 0 (a rules question).
- Stargrunt II: activation budget and pass are unreachable from the UI; fire at a fully wiped target still reported a result (FIXED 2026-12-21: `resolveFireAction` returns `no-target`);
  `activeRoundCombat` ignores the round flag; tie-break does not reroll equal rolls (rules question).
- GREATHELM: the session wedges if the courage phase throws on the last die; resumed rounds lose earlier spend order;
  a clash that fails after damage can double-apply on retry; `isProfileComplete` requires a bonus above 0.
- Simple Skirmish: Run Round has no battle-over guard and wiped sides roll initiative (InCountry has the guard). FIXED 2026-12-21 (`advanceRoundCore` guard, `beginRound` skips wiped sides; tests in `tests/round-control.test.ts`).
- InCountry: activating with an invalid target spends the activation silently; `resolveActivation` does not check its target (FIXED 2026-12-21: friendly, self or wiped targets are refused before any roll);
  `armorRating` shows a dash for a modifier of 0.

## Resume point (updated 2026-12-21; supersedes the 2026-12-14 note)

- Q1 to Q10 above are fixed on `hunt/bug-hunt-1214` (PR #13), each with a test that fails on the old code (verified by
  reverting the source). Claude re-read and finished the parked Luna edits for Q1 to Q5 and wrote Q6 to Q10 directly.
  Independent review caught two regressions in the Q4 fix (a sheet could fail to open on an unmapped hull grade; an
  explicit hull block was rejected); both fixed and tested. Q10 note: the refusal check now runs before the marker reset.
- Second review pass fixed: restore after a first-side fallback restarts pointers (3+ sides); Dirtside advance no longer throws on a stale saved round.
- Dirtside `restoreDirtsideRound` now falls back to the first remaining side when the saved first side has no units (FIXED 2026-12-21 at the source; creation still throws). `refuseIfRoundInProgress` treats a saved round whose first side has no units as stale, so a fresh round may replace it.
- Tests: `tsc --noEmit` clean, 224 files, 1891 tests passed.
- Still open: the "Open, not queued" list above (needs decisions or a live Foundry v14 world). Full Thrust
  `ui/round-control.ts` now has phase-transition tests (`tests/phase-transitions.test.ts`: begin fire phase, plot/fire round
  trip, non-GM refusal); fire-order completion (`advanceFireOrder`) and the per-action handlers are still untested.

## CI policy, 2026-12-21

- Decided by agent (owner may revisit): the `test` workflow no longer runs on draft PRs (`ready_for_review` is a trigger and the job skips
  drafts), and PR runs share a cancelling concurrency group, to stop failure emails from WIP pushes. Pushes to `main` run as before.
  Working pattern: open PRs as draft, run the suite locally, then mark ready.

- Full Thrust `ui/round-control.ts`: `tests/fire-order-handlers.test.ts` covers fire-order completion through the real engine order (doneFiringAction, mayShowDoneFiring, holdShipAction); `tests/plot-cancel.test.ts` covers dialog cancel. 2026-12-28: `tests/fire-handlers.test.ts` covers fireAction, needleAction and salvoAction (phase, side and GM gates, cancel, card, order advance); `tests/fighter-targeting-handlers.test.ts` covers checkTargetingAction, launchFightersAction and recoverFightersAction. Still untested: split-fire, fighterMoveAction, spinal-weapon actions and newBattle/damageControl/importFleet.
- CI race fix (2026-12-21, decided by agent): the concurrency group uses `github.ref` only for non-draft PR runs, so a draft run can never cancel the real ready-for-review run.

- 2026-12-28 review of the 12-21 merges: every source fix was reverted one file at a time and each revert fails at least one test (no test passes without its fix). The tracked Luna run logs under `project/specs/logs/` are untracked (they were already in `.gitignore`).
- Open question for the owner (2026-12-28, found by review): `needleAction` does not mark the needle mount as used and does not advance the fire order, so one activation can fire the needle any number of times (salvo avoids this with `spent`). Whether a needle may fire once per turn is a rules question; not changed.

## 2026-12-28 round two (handlers and bug-hunt)
- Full Thrust handler tests added in `tests/battle-handlers.test.ts`: split fire, fighter move, Nova Cannon, Charge/Fire Wave Gun, New Battle, Damage Control, Import Fleet. Each guarded behaviour was removed in turn and a test fails (27 mutations).
- FIXED: `importFleetAction` threw when the import dialog was closed (it did not use `promptOrCancel`).
- FIXED: New Battle left a charged Wave Gun and the held / thrusted / recovered flags set from the last battle.
- FIXED: Dirtside II `advanceTurnCore` cleared every unit's markers even when no unit token was on the scene (no round could open).
- FIXED: Stargrunt II `restoreStargruntRound` threw when the saved first side had no units left (the round tools were stuck); it now falls back to the first remaining side like Dirtside II and the engine. Its next-turn reset no longer stops at the first unit whose update is rejected (the turn flag now still advances).
- FIXED: Simple Skirmish and InCountry `resolveActivation`: a chat card that failed to post aborted the activation after damage was saved, so a retry attacked twice. A card failure is now logged and the activation completes.
- Not fixed (low value or needs a design choice): Stargrunt II and Dirtside II mark the unit actor activated before the round flag is saved, and Dirtside II skips the write silently when `game.actors.get(unitId)` finds nothing (a rejected flag write leaves the actor marked); reordering needs a design decision.
- Decided by agent (owner may revisit): the Nova Cannon and Wave Gun tools do not check that the ship has such a weapon (the ship data model has no field for it yet); left as is.
