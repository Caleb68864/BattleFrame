# Spec 07 - GREATHELM: malformed saved turnPointer and removed knights in proximity helpers
Depends: none
Verify: packages/battleframe-greathelm/tests
Locks: greathelm

## Goal
A. `packages/battleframe-greathelm/src/round/session.ts` (~line 283) `let turnPointer = restore?.turnPointer ?? 0` is not
sanitised. NaN, negative, non-integer or string values make `(turnPointer + step) % len` NaN/negative, `activePlayerId()`
returns undefined while dice remain and the round is stuck. The surrounding comment says malformed flags must degrade
and never throw. Coerce: a finite non-negative integer is kept (reduced modulo the player count when count > 0),
anything else becomes 0.
B. `packages/battleframe-greathelm/src/ui/round-control.ts` ~273-290 `nearestEnemy` and ~367 `findDefenderInBaseContact`
do not skip removed knights, although session.ts uses `isRemoved(other)`. Make both skip removed knights, using the same
predicate session.ts uses. If `isRemoved` is not exported, import it from where it is defined; do not duplicate logic.

## Tests (new `tests/session-turnpointer.test.ts` and `tests/proximity-removed.test.ts`)
A: restore with turnPointer NaN, -1, "x", 2.5 -> `activePlayerId()` defined and the first die can be spent; valid pointer unchanged.
B: nearest enemy and base-contact helper ignore a removed knight at 0.3" and return the next living one (or none).
Both fail on old code.

## Allowed files
- packages/battleframe-greathelm/src/round/session.ts
- packages/battleframe-greathelm/src/ui/round-control.ts
- packages/battleframe-greathelm/tests/session-turnpointer.test.ts (new)
- packages/battleframe-greathelm/tests/proximity-removed.test.ts (new)
- project/specs/reports/07.md
