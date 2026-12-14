# Spec 05 - Escape actor names in the ownership warning dialog
Depends: none
Verify: packages/battleframe-full-thrust/tests

## Goal
`src/ui/ownership-warning.ts` (~line 68) builds dialog content as a template string with `actorName` unescaped;
names come from imported JSON. Escape the name (and any other interpolated untrusted text) with an HTML-escape helper.
Reuse the escape helper already used by `src/ui/round-control.ts` (`escapeHtml`) if it is exported or can be moved to a
shared small module you own; otherwise add a local one. If you must export it from round-control.ts do NOT; add a new
file `src/ui/escape-html.ts` and import it only in ownership-warning.ts.

## Tests (new `tests/ownership-warning-escape.test.ts`)
Actor name `<img src=x onerror=alert(1)>` yields dialog content containing `&lt;img` and no raw `<img`. Fails on old code.
Mock `DialogV2` as the neighbouring tests do.

## Allowed files
- packages/battleframe-full-thrust/src/ui/ownership-warning.ts
- packages/battleframe-full-thrust/src/ui/escape-html.ts (new)
- packages/battleframe-full-thrust/tests/ownership-warning-escape.test.ts (new)
- project/specs/reports/05.md
