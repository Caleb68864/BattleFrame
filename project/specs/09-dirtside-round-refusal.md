# Spec 09 - Dirtside II: a refused New Round must not wipe unit markers
Depends: none
Verify: packages/battleframe-dirtside-ii/tests

## Goal
`packages/battleframe-dirtside-ii/src/ui/round-control.ts` (~lines 185-200, `advanceTurnCore`) runs `turnEndUpdate()` on
every unit (clearing `system.activated` and `system.underFire`) BEFORE calling `advanceRoundCore`, which may return
`inProgress` and refuse. Result: clicking end-turn/ready during an in-progress round clears the markers though nothing
advanced. Required: make the refusal check first (or run the unit resets only after `advanceRoundCore` actually starts
the next round), so a refused advance changes no unit. Read how Stargrunt II (`packages/battleframe-stargrunt-ii/src/ui/round-control.ts`,
read-only) checks `isTurnComplete()` before resetting, and match that approach. Do not change successful-advance behaviour.

## Tests (new `tests/advance-refused-keeps-markers.test.ts`)
In-progress round + advance -> returns the refusal and no unit update is issued; completed round + advance -> units reset as
before. Fails on old code. Use the existing test mocks for Foundry globals in neighbouring tests.

## Allowed files
- packages/battleframe-dirtside-ii/src/ui/round-control.ts
- packages/battleframe-dirtside-ii/tests/advance-refused-keeps-markers.test.ts (new)
- project/specs/reports/09.md
