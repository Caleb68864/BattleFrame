# Spec 08 - InCountry controlPointsFor with an omitted wonInitiative
Depends: none
Verify: packages/battleframe-incountry/tests

## Goal
`packages/battleframe-incountry/src/round/command.ts` ~lines 49-50: `!wonInitiative` is true when the argument is omitted,
so `controlPointsFor({control:1, initiative:2, bonusOnLosingInitiative:2})` returns 3. The doc comment says `wonInitiative`
may be omitted when no bonus is in play. Required: apply the losing-initiative bonus only when `wonInitiative === false`.
Omitted/undefined means no bonus. Explicit true and false behave as before.

## Tests (new `tests/control-points-omitted.test.ts`)
Omitted -> 1 (no bonus); explicit false -> 3; explicit true -> 1. Fails on old code.

## Allowed files
- packages/battleframe-incountry/src/round/command.ts
- packages/battleframe-incountry/tests/control-points-omitted.test.ts (new)
- project/specs/reports/08.md
