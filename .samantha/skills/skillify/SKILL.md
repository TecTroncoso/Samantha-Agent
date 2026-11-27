---
name: skillify
description: Capture the repeatable process of this session as a reusable Samantha skill. Invoke it at the end of a process worth repeating, with an optional description of what to capture.
disable-model-invocation: true
---

# Skillify

You are capturing this session's repeatable process as a reusable Samantha skill.

## Step 1: Analyze the session

Before asking anything, work out on your own:

- What repeatable process was performed, and what its inputs are.
- The distinct steps, in order.
- The success artifacts of each step. Not "wrote the code", but "the file exists, the test passes, the output matches".
- Where the user corrected you or steered the process. Those corrections are the most valuable part of the skill.
- Which tools the process needed.
- Whether it runs inline in the current conversation or as a subagent with its own context.

## Step 2: Interview the user

Ask in plain text. Ask concrete questions, a few at a time, and wait for the answers. Do not write anything yet.

Round 1, high level: propose a name and a one-line description, plus the success criteria. Ask the user to confirm or rename.

Round 2, structure: present the steps as a numbered list. If the skill takes arguments, propose them. Ask whether it runs inline or as a subagent.

Round 3, per step: for each step that is not obvious, ask what it produces for later steps, what proves it succeeded, whether the user must confirm before it runs, and whether independent steps could run in parallel.

Stop when you have enough. Do not over-ask for a simple process.

## Step 3: Write the skill

Create `.samantha/skills/<name>/SKILL.md`. Samantha loads the skills in that directory.

Use this format:

```markdown
---
name: <kebab-case-name>
description: <one line: when to use this skill>
disable-model-invocation: true
---

# <Title>

## Inputs
- `<argument>`: what it is

## Goal
What this workflow achieves, and the artifact that proves it.

## Steps

### 1. <Step name>
What to do, with the exact commands and tools.

**Success criteria**: how you know this step is done.
```

Rules:

- Every step needs a success criteria.
- Keep it short. A skill that does not fit on one screen is a prompt, not a skill.
- Set `disable-model-invocation: true` when the skill should only run when the user asks for it. Leave it out when the model should pick it up by itself from the description.
- Mention the tools the skill needs in the body. The permission rules live in `.samantha/permissions.json`, not in the skill.

## Step 4: Confirm and save

Show the complete file content in a fenced markdown block, ask the user to confirm, then write it with the `write` tool.

Tell the user:

- where the file was saved,
- that it runs with `/skill:<name>` and, unless `disable-model-invocation` is set, also automatically when the description matches,
- that they can edit `SKILL.md` directly to refine it.
