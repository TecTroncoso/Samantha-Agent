---
description: Review persistent memory and propose changes
---
Review the persistent memory for this project and produce a clear report of proposed changes, grouped by action. Do NOT apply changes yet; present the proposals for user approval.

## 1. Gather the memory layers

Read `MEMORY.md` and the memory files it links to. Read the project's `AGENTS.md` and `CLAUDE.md` if they exist. The memory index is already in your system prompt, but read the files themselves before proposing changes.

## 2. Classify each memory

For every substantive memory entry, decide where it belongs:
- `AGENTS.md`: project conventions and instructions that every contributor should follow.
- A memory file: durable context that is specific to this user, this project's history, or an external reference.
- Remove: stale, duplicated, derivable from the repository, or no longer relevant.

Do not move secrets, credentials, or transient task details into any memory.

## 3. Check for gaps

Look for durable user preferences, corrections, or project constraints that came up in this session and are not yet saved. Propose them as new memory files with a name, description, type, and body.

## 4. Report

Group the output by action:
- Promote to AGENTS.md
- Update existing memory
- Create new memory
- Remove stale memory

For each item, show the target file and the exact text to add, change, or remove. Keep the report concise. After the user approves, apply the changes with write and edit.
