# Spec 06 - Restoring a saved activation order when the first side has no units
Depends: none
Verify: packages/battleframe/tests

## Goal
`packages/battleframe/src/rounds/activation.ts`: `restoreActivationOrder` always passes the persisted `state.firstSideId`
to the order builder, whose `orderedSides` throws `IllegalActivationError` when that side has no units any more (all its
tokens deleted mid-round). Restore then throws and the round cannot be controlled. Required: on RESTORE ONLY, if the
saved first side is absent from the current units, fall back to the first remaining side (in the existing side order) and
restore without throwing. Creating a new order with an unknown first side must still throw (existing test
`tests/activation.test.ts` ~line 169). Keep the saved priority/main pointers within range of the new sides array
(clamp to a valid index, or reset to 0 if out of range).

## Tests (new `tests/activation-restore-missing-side.test.ts`)
Create an order with sides A (first) and B; serialize; restore with only B's units -> no throw, active side is B.
Creation with an unknown first side still throws. Pointers out of range are clamped. First case fails on old code.

## Allowed files
- packages/battleframe/src/rounds/activation.ts
- packages/battleframe/tests/activation-restore-missing-side.test.ts (new)
- project/specs/reports/06.md
