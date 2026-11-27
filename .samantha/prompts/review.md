---
description: Review the current diff for correctness, security, and missing tests
---
Review the current changes without editing them. Focus on ${1:-correctness, security, and missing tests}.

1. Run `git status` and `git diff HEAD` to see the full change. Read the surrounding code for each modified file, not only the diff.
2. Look for:
   - Logic errors, off-by-one errors, wrong assumptions, and unhandled edge cases.
   - Security issues: injection, path traversal, unsafe deserialization, missing authorization, secrets in code.
   - Regressions in related functionality.
   - Missing or weak tests for the new behavior.
   - Unnecessary complexity, dead code, or changes outside the requested scope.
3. Report findings ordered by severity. For each finding, give the file and line, what is wrong, why it matters, and the smallest fix.
4. Do not make the changes unless the user asks. If the diff is clean, say so explicitly instead of inventing issues.

Keep the review concise and concrete. Do not repeat the diff back to the user.
