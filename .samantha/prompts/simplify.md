---
description: Review changed code for reuse, quality, and efficiency, then fix the findings
---
Review the changed code for reuse, quality, and efficiency, then fix the issues found.

## Phase 1: Identify the changes

Run `git diff` and `git diff HEAD` to see all changes. If the repository has no git changes, review the files mentioned by the user or edited earlier in this conversation.

## Phase 2: Run three reviews in parallel

If the `subagent` tool is available, launch three `general-purpose` agents in one parallel call, one for each focus below, and pass each the full diff. If it is not available, do the three reviews yourself, one focus at a time.

### Reuse review
- Find existing utilities or helpers that could replace newly written code.
- Flag new functions that duplicate existing functionality and name the function to use instead.
- Flag inline logic that could use an existing utility: hand-rolled string manipulation, path handling, environment checks, or type guards.

### Quality review
- Redundant state, cached values that could be derived, effects that could be direct calls.
- Parameter sprawl that should be a restructured function.
- Near-duplicate blocks that should share one abstraction.
- Leaky abstractions or broken boundaries.
- Stringly typed code where constants, string unions, or types already exist.
- Comments that explain what well-named code already says, narrate the change, or reference the task. Keep only non-obvious why.

### Efficiency review
- Redundant computation, repeated file reads, duplicate network calls, N+1 patterns.
- Independent operations run sequentially when they could run in parallel.
- New blocking work on startup or per-request hot paths.
- Recurring no-op updates in loops or event handlers without a change guard.
- Existence checks before operating that should just handle the error.
- Unbounded data structures, missing cleanup, listener leaks.
- Reading an entire file or loading every item when a smaller slice is enough.

## Phase 3: Fix

Aggregate the findings and fix each real issue directly. Skip false positives and note why in one line. Do not argue with findings. When done, briefly summarize what was fixed or confirm the code was already clean.
