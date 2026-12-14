# Spec 02 - Fighter attacks use surviving point defence
Depends: none
Verify: packages/battleframe-full-thrust/tests

## Goal
`packages/battleframe-full-thrust/src/combat/fire-fighters.ts` (~line 132) reads `target.system.pds` (design count).
`combat/missile.ts` and `combat/salvo.ts` use `remainingPds(...)` (`pds - pdsLost`). Make fighter attacks use the
same helper so a target with `pds: 3, pdsLost: 3` rolls zero anti-fighter dice.

## Tests (new file `tests/fire-fighters-pds.test.ts`)
Target with pds 3, pdsLost 3 -> zero PDS dice rolled; pds 3, pdsLost 1 -> two; missing pdsLost -> pds unchanged.
Fails on old code.

## Allowed files
- packages/battleframe-full-thrust/src/combat/fire-fighters.ts
- packages/battleframe-full-thrust/tests/fire-fighters-pds.test.ts (new)
- project/specs/reports/02.md
