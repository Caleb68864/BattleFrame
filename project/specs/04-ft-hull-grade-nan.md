# Spec 04 - A hull grade missing from the rules profile must not give NaN
Depends: none
Verify: packages/battleframe-full-thrust/tests

## Goal
`src/ship/variable-hull.ts` `hullBoxesForGrade` reads `requireRules().variableHullGradePercent[grade]`, which is
`undefined` when the profile omits that grade, giving `NaN` boxes (reached through `src/data/fleet-import.ts` ~line 75
via `hullTrackForGrade`; import accepts any grade in `HULL_GRADES`). Required: if the profile has no finite
percentage for the grade, `hullBoxesForGrade` throws a clear Error naming the grade, and the fleet import reports it
as an ordinary import error for that ship (use the import's existing error mechanism) instead of producing a NaN hull.
Make no change when the value is present. Do not add rules numbers.

## Tests (new `tests/hull-grade-missing.test.ts`)
Profile `{variableHullGradePercent:{average:30}}` with grade `super` -> error/import error, never NaN; a present grade
still works. Fails on old code.

## Allowed files
- packages/battleframe-full-thrust/src/ship/variable-hull.ts
- packages/battleframe-full-thrust/src/data/fleet-import.ts
- packages/battleframe-full-thrust/tests/hull-grade-missing.test.ts (new)
- project/specs/reports/04.md
