---
description: Analyze this repository and create or improve AGENTS.md
---
Analyze this repository and create or improve `AGENTS.md`, the instruction file loaded into future Samantha sessions.

Read the manifest files (package.json, Cargo.toml, pyproject.toml, go.mod, pom.xml, and similar), the README, Makefile or build configs, CI config, lint and format configs, and any existing `AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, `.cursorrules`, `.github/copilot-instructions.md`, `.windsurfrules`, or `.clinerules`. Explore enough of the code to understand the architecture; do not rely only on the README.

Include only information a future agent would get wrong without it:
- Build, test, and lint commands that are not obvious from the manifest, including how to run one test.
- Code style rules that differ from language defaults.
- Testing instructions and quirks.
- Repo etiquette: branch naming, PR conventions, commit style.
- Required environment variables or setup steps.
- Non-obvious gotchas or architectural decisions.
- Important parts of existing AI tool configs.

Exclude:
- File-by-file structure or component lists that can be discovered by reading the code.
- Standard language conventions the model already knows.
- Generic advice such as "write clean code" or "handle errors".
- Detailed API docs or long tutorials. Reference them with `@path/to/file` instead.
- Information that changes frequently. Reference the source instead.
- Sections such as "Common Development Tasks" or "Tips for Development" unless the content is explicitly in a file you read.

Prefix the file with:

```
# AGENTS.md

This file provides guidance to coding agents working with code in this repository.
```

If `AGENTS.md` already exists, read it and propose specific changes as diffs with a short reason for each. Do not silently overwrite it. If something important is unclear after exploring, ask the user instead of inventing it.
