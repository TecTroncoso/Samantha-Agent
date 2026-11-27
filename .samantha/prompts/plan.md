---
description: Explore read-only and produce an implementation plan
---
Plan the implementation of: ${@:-the current task}

Stay read-only. Do not edit, write, or create files while planning. Use read, grep, find, ls, and read-only bash commands to understand the codebase.

1. Restate the goal and the constraints you can infer from the request and the repository.
2. Find the existing patterns, conventions, and similar features that the implementation should follow.
3. Trace the relevant code paths and identify the files that must change.
4. Design the smallest implementation that satisfies the request. Note the trade-offs and any decision that needs the user's input.
5. Write a numbered implementation plan with dependencies and the order of work.
6. End with:

### Critical Files for Implementation
- path/to/file1
- path/to/file2
- path/to/file3

Present the plan and wait for approval before writing code.
