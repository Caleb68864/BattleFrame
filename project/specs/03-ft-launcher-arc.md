# Spec 03 - Salvo and needle launchers: pick one that bears
Depends: none
Verify: packages/battleframe-full-thrust/tests

## Goal
`src/combat/salvo.ts` (~line 62, `findIndex(kind === "salvo" && !destroyed && !spent)`) and `src/combat/needle.ts`
(~line 52, `find(kind === "needle" && !destroyed)`) take the first usable launcher and arc-check only it. With two
salvo launchers, first arc `["A"]`, second `["F"]`, and a target dead ahead, the result is `out-of-arc` though the
second launcher bears. Choose the first usable launcher whose arc covers the target, using the arc test the files
already use. If none bears, return the same `out-of-arc` result as today. Do not change other behaviour.

## Tests (new `tests/launcher-arc.test.ts`)
Salvo and needle: first launcher cannot bear, second can -> fires the second (and marks the right one spent).
Both cannot bear -> `out-of-arc`. Only launcher bears -> unchanged. The first case fails on old code.

## Allowed files
- packages/battleframe-full-thrust/src/combat/salvo.ts
- packages/battleframe-full-thrust/src/combat/needle.ts
- packages/battleframe-full-thrust/tests/launcher-arc.test.ts (new)
- project/specs/reports/03.md
