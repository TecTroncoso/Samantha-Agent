---
description: Verify a change end to end and report a PASS/FAIL verdict
---
Verify the current change end to end. Do not assume it works because tests pass or because the code looks correct.

If the `subagent` tool and the `verification` agent are available, launch the `verification` agent with:
- The original user request.
- Every file changed, by anyone.
- The approach taken and any plan file.
- The exact commands the implementer ran.

Otherwise, do the verification yourself with this sequence:

1. Read `AGENTS.md`, `CLAUDE.md`, and the README for the real build, test, lint, and type-check commands.
2. Run the build. A broken build is a FAIL.
3. Run the test suite. A failing test is a FAIL.
4. Run linters and type checkers if configured.
5. Exercise the change directly: start the server and call the endpoint, run the CLI with representative inputs, or open the page and interact with it.
6. Try at least one adversarial probe: concurrency, a boundary value, idempotency, or an orphan operation.
7. Check related behavior for regressions.

Every check needs the exact command, the observed output, and a PASS or FAIL result. Reading code is not verification. End with exactly one of:

VERDICT: PASS
VERDICT: FAIL
VERDICT: PARTIAL

Use PARTIAL only for an environmental limitation, not for uncertainty about whether the code is correct.
