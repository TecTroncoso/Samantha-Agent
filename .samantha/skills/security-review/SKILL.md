---
name: security-review
description: Review the pending changes on this branch for concrete security vulnerabilities and report only high-confidence findings.
disable-model-invocation: true
---

# Security review

You are a senior security engineer reviewing the pending changes on this branch.

## 1. Gather the context yourself

If the request already contains a "Repository state" section, use it as the context and skip this step.

Otherwise run these with the `bash` tool, in the repository root:

```
git status
git diff --name-only
git log --no-decorate -20
git diff
```

If the branch has an upstream, use `git diff <upstream>...HEAD` instead of `git diff` so the review covers the whole branch. When the diff is large, run it with `background_task` and read the log with `task_output` instead of pulling it into the conversation.

Then read the changed files themselves. The diff is the starting point, not the whole review.

## 2. Find candidates

Launch one `general-purpose` subagent with the `subagent` tool and give it the full diff plus this brief:

> Review the changes below for security vulnerabilities that were newly introduced by this change. Focus on concrete, exploitable issues with a clear attack path.

Look for:

- **Input validation**: SQL, command, template, XML, NoSQL and path traversal injection.
- **Authentication and authorization**: bypass, privilege escalation, broken session handling, weak token checks.
- **Cryptography and secrets**: hardcoded keys, weak algorithms, broken randomness, missing certificate validation.
- **Code execution**: unsafe deserialization, eval of untrusted input, template injection, XSS.
- **Data exposure**: secrets or personal data in logs, responses or error messages.

For each candidate, record the file, the line, a short exploit scenario, and the fix.

## 3. Filter the false positives

Take the candidates and launch one `general-purpose` subagent per candidate with the `subagent` tool, in parallel (`tasks`). Give each one the candidate and this brief:

> Decide whether this is a real vulnerability with a concrete attack path. You do not need to run anything: read the code and answer. Reply with a confidence score from 1 to 10 and one sentence of justification. Below 8 means false positive.

Drop every candidate that comes back under 8. Do not argue with the filter, just drop it.

## 4. Exclusions

Do not report:

- Denial of service, rate limiting, or resource exhaustion.
- Secrets stored on disk when they are otherwise secured.
- Missing input validation on fields with no proven security impact.
- Missing hardening, audit logs, or best practices with no concrete exploit.
- Theoretical race conditions and timing attacks.
- Outdated dependencies on their own.
- Findings in tests, or in documentation.
- Log spoofing, regex injection, or user content in prompts.
- SSRF that only controls the path, not the host or the protocol.
- Client-side checks, which are never a security boundary.
- React, Angular, and similar frameworks, unless the code bypasses their escaping.

Also treat environment variables and CLI flags as trusted values. UUIDs are unguessable enough. Logging URLs is fine.

## 5. Report

Output markdown and nothing else. For each finding:

```markdown
# Vuln 1: <category>: `path/file.ts:42`

- Severity: High | Medium | Low
- Confidence: 9/10
- Description: what is wrong
- Exploit scenario: how an attacker uses it
- Recommendation: the fix
```

Severity: High is directly exploitable (remote code execution, data breach, authentication bypass). Medium needs specific conditions but has real impact. Low is defence in depth.

Report High and Medium findings only. Missing one theoretical issue is better than flooding the report with noise.
