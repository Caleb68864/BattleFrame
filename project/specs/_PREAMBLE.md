# Standing rules for every Luna spec run

You implement exactly one spec (below the divider) in the BattleFrame repo (a TypeScript Foundry VTT
monorepo, npm workspaces, vitest) at the current working directory. You run unattended: nobody answers
questions. When ambiguous, choose the smaller, safer reading, record the choice in your report, continue.

## Hard limits
- Other agents work in this same directory on other specs that own other files. Edit only the paths under
  "Allowed files", plus your own report `project/specs/reports/NN.md`. Never touch any other file.
- Do NOT invent game-rules text, numbers or tables. Fix the defect only; change no behaviour beyond what the spec says.
- No network, no package installs, no git commands that write.
- Never weaken, skip or delete an existing test. If an existing test pins the buggy behaviour, update that
  one assertion to the correct behaviour and say so in the report.
- Every fix needs a new test that FAILS on the old code. Prove it: write the test first, run it, confirm it
  fails for the stated reason, then fix.
- No live Foundry exists. Mocked tests are mocked evidence; say so in the report.

## Running tests
Focused: `npx vitest run <paths>`. Typecheck: `npx tsc --noEmit` (must stay clean). Before finishing run
`npx vitest run` once (full) and make sure only your changes affect results.

## Report
Write `project/specs/reports/NN.md` with sections `## Result` (first word: done / partial / failed),
`## Changes`, `## Decisions`, `## Not verified`.

---
