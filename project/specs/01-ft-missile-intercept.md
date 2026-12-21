# Spec 01 - Intercepted missiles must not survive
Depends: none
Verify: packages/battleframe-full-thrust/tests

## Goal
In Full Thrust, a missile destroyed by point defence is removed and reported as intercepted.
Defect: `combat/missile.ts` returns `{...idle, intercepted: true}` (so `attacked: false`) for an intercepted
missile. In `src/ui/round-control.ts`, `advanceMissilesCore` computes `struck = report.attacked`, so the
intercepted missile lands in `survivors` and flies again next phase. Also `buildMissileReportHtml` tests
`!report.attacked` before `report.intercepted`, so the "Point defence destroyed the missile" text is unreachable
(the card says "No strike (no target)").

## Required
1. An intercepted missile is not kept in `survivors`; a missile that simply did not attack (no target) still is.
2. `buildMissileReportHtml` shows the intercepted text when `report.intercepted` is true, before the no-strike branch.
3. `tests/round-control.test.ts` ~line 257 uses an invented report with `attacked: true, intercepted: true`;
   change it to the shape the real code produces (`attacked: false, intercepted: true`).

## Tests (new, in a new file `packages/battleframe-full-thrust/tests/missile-intercept.test.ts`)
a. Report card HTML for `{attacked:false, intercepted:true}` contains the intercepted wording, not the no-target wording.
b. An advance with one missile whose report is intercepted leaves zero survivors; with a plain miss leaves one.
   If `advanceMissilesCore` cannot be driven without Foundry globals, extract the survivor decision into a small
   exported pure function in round-control.ts and test that.

## Allowed files
- packages/battleframe-full-thrust/src/ui/round-control.ts
- packages/battleframe-full-thrust/tests/round-control.test.ts
- packages/battleframe-full-thrust/tests/missile-intercept.test.ts (new)
- project/specs/reports/01.md
