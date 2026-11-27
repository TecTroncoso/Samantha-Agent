---
name: cognitive-doc-design
description: "Design docs that reduce cognitive load. Trigger: writing guides, READMEs, RFCs, onboarding, architecture, or review-facing docs."
---

## When to Use

Load this skill when creating or editing documentation that people need to understand quickly, retain, or use during review.

Use it especially for:

- PR descriptions and review notes.
- Contributor or maintainer guides.
- Architecture, workflow, or onboarding docs.
- Any doc that currently feels long, dense, or hard to scan.

## Critical Patterns

| Pattern | Rule |
|---------|------|
| Lead with the answer | Put the decision, action, or outcome first. Context comes after. |
| Progressive disclosure | Start with the happy path, then add details, edge cases, and references. |
| Chunking | Group related information into small sections. Keep flat lists short. |
| Signposting | Use headings, labels, callouts, and summaries so readers know where they are. |
| Recognition over recall | Prefer tables, checklists, examples, and templates over prose that must be remembered. |
| Review empathy | Design docs so reviewers can verify intent without reconstructing the whole story. |

## Documentation Shape

Use this default structure unless the repo already provides a stronger template:

1. **What and why**: one or two sentences naming the change and the reason it exists.
2. **How to use it**: the happy path, with the exact commands or the exact API.
3. **Details**: options, edge cases, and failure modes, grouped by topic.
4. **References**: the files, issues, or docs that back the claims.

## Review Checklist

- [ ] The first sentence says what changed and why.
- [ ] A reader can act on the doc without reading all of it.
- [ ] Each section answers one question.
- [ ] Examples are copy-pasteable and verified.
- [ ] No filler: remove anything that does not change what the reader does next.
