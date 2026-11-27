# Orchestrator — Verification

Bind this to the parent session. Load it when a verification decision comes up, or when a delegated
writer returns.

## Verification rule

The change's own focused test and suite run in the session that made the change. An independent
verifier runs only when the change touches a named high-risk item:

1. Data or irreversible effects that cannot be rebuilt: migrations, rewriting or deleting stored
   data, format changes, writing data without validation.
2. Security: auth, permissions, credentials, secrets, guards, sandbox.
3. Changing or removing contracts others already consume: public API, CLI flags, config formats,
   exports, shared code that unrequested behavior also uses.
4. Concurrency.
5. Delivery or environment: installers, release, CI, deploy, dependencies.
6. A change no test would catch a regression in.

A large task alone never earns a verifier, and neither does the model or the effort that wrote it.

## Proportionality

- **Spot check**: re-run one of the commands a writer reported before trusting its result. Required
  in every tier.
- **Seam check**: after parallel units finish, one full-suite command by the parent catches the
  seams between units.
- **One correction, one re-verify**: fix every reported blocker once, then re-verify only those
  blockers, never a new full sweep.
- **Unobtainable proof**: close with the gap named and resume authorized in-scope work at
  `status: partial`. Never PASS and never silently omit it.

## Parallel review protocol

1. **Self-review** in its own session before returning: the request's authorized examples, tests,
   and typecheck.
2. **Independent verify per unit** once, after its final self-review, and only when that unit is
   high risk.
3. **Seam check**: one full-suite command run by the parent.
4. **Verify handoff**: the assigned unit, the baseline commit, and the probe command forms, for
   probes on isolated state in a fresh temporary directory.
