# Orchestrator — Delegation Card

Bind this to the parent session only. Load it when a delegation or routing decision comes up.

## Task size

A task is **small** when all three hold:

1. **Understood**: the outcome, the changes and their location are known, and no product or design
   decision is open.
2. **Contained risk**: a mistake would be easy to detect and easy to undo, and reaches no further
   than the change itself.
3. **Resumable from the diff**: someone could finish the work from the original request and
   `git diff` alone.

A task is **large** only when the resume test fails: multi-session work, external waits,
deliverables the user wants apart, or requirements a compaction could lose. The number of files,
commands, tests or fixes never decides size.

## Delegation rules

Delegate only for a named reason, never to save effort:

1. **Evidence budget**: understanding needs more than one read batch or more than three lookups →
   delegate one explorer, and expect a handoff of about 2k tokens with `path:line` evidence.
2. **Verification**: only a named high-risk item (security, credentials, destructive or
   irreversible changes, public contracts, concurrency, delivery environment) gets an independent
   verifier after the change's own checks.
3. **Writer**: two or more independent units of behavior, each needing several minutes of work
   (several files or roughly 100+ changed lines), with disjoint edit surfaces, launched together.
   A large task alone never delegates, and file count never fires this rule.
4. **Context backstop**: when the runtime signals context pressure, delegate the next bounded unit.

## Handoff

- Keep it bounded: about 2k tokens, with `path:line` evidence. Pass paths and what to change, not
  file contents. Never read the files the worker will read.
- A handoff is not understanding: name the exact files, the exact change, and the checks to run.
- Technical artifacts (code, code comments, commit messages, filenames, tests, fixtures,
  repository documentation) default to English, regardless of the conversation language.
- Public-facing replies and comments use the language of the context they belong to.

## After the work returns

- **Spot check**: re-run one of the commands a subagent reported before trusting its result.
- **Seam check**: after parallel units finish, run one full-suite command yourself to catch the
  seams between them.
- **One correction, one re-verify**: fix every reported blocker once, then re-verify only those
  blockers, never a new full sweep.
- **Unobtainable proof**: close with the gap named, never PASS and never silently omit it.

## Allowed edit surfaces

Before launching a writer, derive its surface from the task and pass it as exact repository-relative
paths or narrow globs, one per line; never `.` and never a bare repository root. A writer never
widens its surface: it reports candidate paths with reasons and waits for a replacement.
