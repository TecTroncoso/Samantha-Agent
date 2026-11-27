---
name: issue-creation
description: "Create and triage GitHub issues from repository evidence. Trigger: issue creation, bug reports, feature requests, or issue approval."
---

# Issue Creation

## Core Rule

Discover the target repository's contribution workflow before proposing or publishing. YAML Issue Forms are the format authority for the default automated path: materialize reviewed answers into a private `BODY_FILE` and publish with `--body-file`.

## Authorization

Before any `gh auth status` or target read, require explicit human authorization for the remote destination (exact host and repository), the operation (including discovery and intended issue creation), and the credential/session to use. A local checkout is not authorization. If any is missing or ambiguous, stop locally; never probe credentials or sessions to resolve ambiguity.

Run the checks below only with the authorized credential/session against the authorized destination, and verify the discovered `REPO`, `HOST`, and `TARGET` match it before continuing. Never switch identities or targets implicitly.

## Safe Discovery

Once authorized, run read-only checks:

```bash
gh auth status
REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
REPO_URL="$(gh repo view --json url -q .url)"
HOST="${REPO_URL#*://}"
HOST="${HOST%%/*}"
TARGET="$HOST/$REPO"
gh repo view --json nameWithOwner,url,hasDiscussionsEnabled,hasIssuesEnabled,isBlankIssuesEnabled
git ls-files README.md CONTRIBUTING.md CONTRIBUTING.* .github/CONTRIBUTING.md .github/ISSUE_TEMPLATE .github/ISSUE_TEMPLATE/config.yml
gh api --hostname "$HOST" --paginate "repos/$REPO/labels?per_page=100" --jq '.[].name'
```

Inspect `README.md`, contribution instructions, `.github/ISSUE_TEMPLATE/config.yml` contact links, forms, labels, and open and closed issues. For questions/support, follow repository-prescribed Discussions/contact routing when available; otherwise ask or stop. Fail closed before mutation when authentication, target verification, issue availability, policy, form selection, or required metadata is missing or ambiguous. A blank fallback is allowed only when `isBlankIssuesEnabled` is explicitly true.

## Labels

Build `LABEL_ARGS` only from reviewed labels that exist and that repository policy permits the actor to apply:

```bash
LABEL_ARGS=()
LABEL_ARGS+=(--label "$LABEL") # Repeat only for each permitted discovered label.
```

Treat repository-protected labels (for example `status:approved` or `size:exception`) as protected: include one only with a current, exact, label-specific human instruction for this target and creation action, and repository policy permission. If that proof is missing, skip the protected label when the form and policy permit omitting it; if it is required, fail closed without creating the issue. Never replace it with another label or use a write to probe permission.

## Duplicate And Form Decision

Search open and closed issues for duplicates before drafting. If a close match exists, comment on it instead of opening a new issue. Otherwise select the form the repository provides for the issue type, answer every required field with repository evidence, and keep the answer concise and reproducible.

## Publish

Write the reviewed body to a private `BODY_FILE` and publish with `--body-file`. Report the created issue URL and its number. Never publish with a body passed on the command line.

```bash
gh issue create --title "$TITLE" --body-file "$BODY_FILE" "${LABEL_ARGS[@]}"
```
