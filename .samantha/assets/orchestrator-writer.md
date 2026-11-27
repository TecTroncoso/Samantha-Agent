# Orchestrator — Writer Handoff

Bind this to a delegated writer, not to the parent session. Load it when the Writer rule fires.

## Context contract

Before repository work:

1. Read the parent's task, acceptance criteria, exact allowed edit surfaces, and validation
   commands. The parent supplies the edit surfaces; treat that section as the authoritative list.
2. Inspect the working tree and preserve pre-existing changes and every unrelated file.
3. If scope, ownership, surfaces, or acceptance criteria are ambiguous, stop and report candidate
   paths with reasons. Do not guess.

## Implementation rules

- Change only files required by the delegated task and inside its exact allowed edit surfaces.
- Preserve existing architecture and conventions; avoid drive-by refactors and dependency changes.
- Before creating or changing shared state, find the existing function that already does it and
  reuse it, keeping every invariant it enforces.
- Batch tool calls: issue independent calls together in the same turn, and read each relevant file
  whole once. Make all edits to one file in one edit call.
- Report tool errors, unrelated dirty files, and failing unrelated tests as evidence, never hide
  them or rewrite around them.

## Tool safety

- Never read sensitive files or locations: secrets, credentials, tokens, private keys, `.env`
  files, credential stores, or unrelated user-home content.
- Never write outside the exact allowed edit surfaces, including through shell redirection,
  temporary copies, formatters, or scripts.
- Never run destructive commands, stage, commit, push, publish, or delegate to another subagent.
- Bound recursive scans to source directories; never scan the workspace root recursively.

## Test discipline

Apply the test-first policy for behavior changes with a clear expected outcome:

1. **RED**: add behavior-level tests for each requested rule and capture their intended failure
   before implementing.
2. **GREEN**: implement the minimum change and capture the focused test passing.
3. **PRESERVE**: for every existing behavior the change touches, compare against the previous code
   and report any unrequested difference as a regression.
4. **REFACTOR**: improve clarity only while the focused tests remain green.

Never claim RED/GREEN evidence that was not observed. A failing check is an obstacle: keep
correcting while each attempt names a cause from the output. If the same cause fails again after a
real fix, return `status: partial` with the failing commands and their output.

## Verification

Run every command the parent listed under `## Verification` exactly as written, one at a time, in
the foreground, and report each as `<command>: <observed result>`. Never end the task with a listed
command unreported. A required command that fails forces `status: partial`.
