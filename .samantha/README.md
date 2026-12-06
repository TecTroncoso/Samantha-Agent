# Samantha portable configuration

Everything Samantha needs to run lives in this directory. It travels with the project: the
settings, the extensions, the subagents, and the prompt templates are part of the repository,
while the runtime state (credentials, sessions, memory, task logs, trust decisions) is ignored by
git.

```
.samantha/
  settings.json          default tools and session settings
  permissions.json       rules for the permission gate (optional)
  hooks.json             commands that run around the agent's work (optional)
  profiles.json          model and thinking assignments per role (optional)
  system-prompt.md       the sections of the system prompt
  formatters.json        the formatters to run after a write (optional)
  extensions/            todo, memory, subagent, plan-mode, web-fetch, web-search, skill-tool,
                         microcompact, permissions, background-task, format-on-write,
                         system-prompt, question, nested-instructions, instructions,
                         git-commands, statusline, rewind, worktree, lsp, hooks,
                         notifications, styles, parent-messaging, references,
                         openai-compatible, profiles, goal
  agents/                explore, plan, general-purpose, verification,
                         gentle-ai-explore, gentle-ai-verify, gentle-ai-worker,
                         jd-judge-a, jd-judge-b, jd-fix-agent,
                         review-risk, review-readability, review-reliability, review-resilience
  prompts/               /init, /simplify, /remember, /verify, /review, /plan
  skills/                skillify, security-review, update-config, debug, comment-writer,
                         work-unit-commits, cognitive-doc-design, issue-creation, branch-pr,
                         hyperframes, hyperframes-cli, hyperframes-registry, media-use,
                         reverse-any-video, style-sampling, security-audit
  assets/                orchestrator-delegation.md, orchestrator-writer.md,
                         orchestrator-verification.md
```

An extension is a file in `extensions/`, or a folder in `extensions/` with an `index.ts` in it.
The files next to that `index.ts` are helpers of the extension and are not loaded on their own.

## System prompt

`system-prompt.md` holds the prompt the agent starts with. Each block is one section of the
prompt, and the `system-prompt` extension puts them in the prompt in place of the core's own
version of the same section:

```
<preamble>
You are Samantha, ...
</preamble>

<system>
# System
- ...
</system>
```

The `{tool_hints}` placeholder is replaced with the hints for the tools that are active in the
session, and `{readme}`, `{docs}`, and `{examples}` with the paths of the installed
documentation. When the file is missing, the core prompt is used unchanged.

The blocks that ship with Samantha are `preamble`, `system`, `orchestrator`, `persona`, `language_and_artifacts`,
`response_discipline`, `skill_loading`, `doing_tasks`, `following_conventions`,
`executing_actions`, `proactiveness`, `using_your_tools`, `tone_and_style`,
`output_efficiency`, and `docs`. The text merges the Claude Code prompt and
the opencode prompt with the rules that came out of using both: the security boundary and the
"verify before reporting" rule come from Claude Code, the conventions and proactiveness
sections from opencode.

The `persona` block keeps the senior architect always active: a teacher who pushes back when
someone asks for code without context, explains why with technical reasons, and shows the correct
way with examples. `language_and_artifacts` separates the reply language from the artifacts:
replies follow the user's language, but code, code comments, commit messages, UI copy, tests and
repository documentation default to English. `response_discipline` covers one question at a time,
no option menus without a real fork, and never agreeing with the user without verification.
`skill_loading` requires checking whether a skill matches before every response.

## Skills

The skills in `skills/` are Samantha's own, ported from Claude Code and adapted to this harness: the
`subagent` tool replaces the Agent tool, the memory files replace the memory layers, and the
settings and permission files are the ones described below.

Each skill is a folder with a `SKILL.md` that carries `name` and `description` in its
frontmatter. A skill with `disable-model-invocation: true` only runs when the user asks for it
with `/skill:<name>`; the rest are also picked up by the model when the description matches.

The launcher starts Samantha with `--no-skills --skill <agent dir>/skills`, so the skills in the
user's global directory are not loaded. Only the ones in `.samantha/skills` are.

The `skill` tool lets the model load a skill on demand. It lists the skills with their
descriptions, and loads the one that matches the task, so the instructions of a skill only cost
context when they are needed. A skill with `disable-model-invocation: true` stays out of the
system prompt, but the model can still ask for it by name.

## Launcher isolation

`Samantha.cmd` is the authoritative launcher for the portable configuration. It starts with
`--no-skills --skill <agent dir>/skills`, so only Samantha's skills are loaded. It also starts
with `--no-extensions --extension <agent dir>`, followed by explicit entries for the four
built-in extensions.

This matters when a worktree contains its own copy of `.samantha`: normal extension discovery
would load both the portable copy and the project copy, registering every command and tool
twice. The launcher disables discovery and loads one explicit portable copy instead. An
extension passed by the user on the command line is still loaded.

## Web search

The `web_search` tool searches the web and returns the pages that answer the query, with a title,
a URL, and a short excerpt. The results are untrusted content, so the tool labels them as such and
the prompt tells the model to treat them as data.

The provider is chosen in `settings.json`:

```json
{
  "webSearch": {
    "provider": "duckduckgo",
    "maxResults": 5
  }
}
```

- `duckduckgo` (default) needs no API key.
- `brave`, `tavily`, and `exa` need one. The key never goes in a tracked file: it is read from
  `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, or `EXA_API_KEY`, from `SAMANTHA_WEB_SEARCH_API_KEY`,
  or from `auth.json` in this directory under a `web-search` entry:

  ```json
  { "web-search": { "type": "api_key", "key": "..." } }
  ```

`SAMANTHA_WEB_SEARCH_PROVIDER` overrides the provider for one run.

## Git commands

Two commands gather the state of the repository themselves and hand it to the model, so the model
does not spend a turn running git to find it:

- `/commit` writes the commit: it drafts the message from the diff, stages the files by name, and
  creates the commit. It never pushes, never amends, and never uses `git add -A` or `git add .`.
- `/security-review` runs the `security-review` skill with the diff already in the prompt.

When the working tree is clean, `/security-review` reviews the last commit instead.

## Worktrees

A worktree is a second checkout of the repository on its own branch. It lets the agent work on
an experiment or a large change without touching the files of the checkout where the session
started.

Run `/worktree` to create, enter, or remove a worktree. The model can use the `worktree` tool
with the actions `create`, `list`, and `remove`:

```
worktree({ action: "create", name: "feature" })
```

New worktrees are created under `worktrees/<repository-id>/<name>` in this directory. The
repository id is derived from the repository's common Git directory, so two repositories can
use the same worktree name even when they share an agent directory. Worktree names are limited
to characters that are safe in Git refs and Windows directories.

The branch is `samantha/<name>`. If that branch already exists, the worktree attaches to it but
Samantha does not claim ownership, so it is never deleted automatically. A branch created by
Samantha has a per-worktree ownership ref. Only that ref authorizes `deleteBranch`, and the ref
disappears with the checkout.

Entering a worktree starts a new session whose working directory is the worktree, because a
Samantha session keeps one working directory for its whole life. The replacement keeps the
current model and thinking level. Its handoff contains the original request and the five most
recent requests in full, and reports how many older requests were omitted. If there is no user
request, the replacement does not start a model turn. Before starting the turn, Samantha checks
that the replacement session really opened in the requested worktree.

A worktree with uncommitted changes or commits is not removed by accident. The tool requires
`force: true` for that case and always asks the user to confirm a forced removal or a branch
deletion. Without an interactive confirmation the operation fails closed. The checkout used by
the current session cannot be removed.

Git's `locked` and `prunable` states are shown in the list. A locked worktree cannot be removed,
and a prunable worktree cannot be entered or removed. Samantha never runs `git worktree prune`
automatically because Git's prune affects every stale registration in the repository, including
worktrees it does not manage. Review `git worktree prune --dry-run --verbose` before pruning
manually.

Branch deletion also compares the commit observed before removal with the branch's current
commit. A branch that moved, became checked out in another worktree, or lost its ownership ref
is kept. If another worktree connects to the branch during deletion, Samantha restores the
branch so that the connected checkout does not end up with a missing `HEAD` target. If another
process recreates the branch concurrently, Samantha leaves the new ref untouched and reports
that the deletion did not complete.

The delete-and-verify sequence is not one atomic Git transaction. If the Samantha process is
forcibly terminated after deleting the branch and before the final verification, Git can be
left without that branch. Do not remove the affected worktree in that situation: recover the
commit from the worktree's `HEAD` reflog or from `git fsck --unreachable` before running Git's
garbage collection.

## Language servers

The `lsp` tool provides code intelligence without copying a language server into Samantha:

- `definition` and `implementation` find where a symbol is defined.
- `references` finds the uses of a symbol.
- `hover` returns the server's documentation for a symbol.
- `documentSymbol` lists the symbols in a document; `workspaceSymbols` searches the workspace.
- `diagnostics` returns the diagnostics for a file.

Positions are one-based, like the line and column shown by the file tools. Servers start lazily
when the first matching file is queried. After an `edit`, `write`, or `patch`, files already open
with a server are synchronized so diagnostics stay current. Synchronization follows the server's
`textDocumentSync` capability: an omitted capability means no synchronization, full and
incremental changes use the declared format, `didSave` is independent from `didOpen`/`didClose`,
and a server that declares no change mode is reopened when it accepts open/close notifications.
Pull diagnostics fall back to already published diagnostics only when the server reports that
`textDocument/diagnostic` is unsupported; every other protocol error is reported. The tool and
the `/lsp` command are optional: a missing server does not prevent the rest of Samantha from
working.

Configure servers in `lsp.json` in this directory. A trusted project can also use
`.samantha/lsp.json`. Servers are routed in this order: project entries first, global entries
second, and the built-in TypeScript, Python, Go, and Rust entries last. A project entry with
the same name replaces the global entry; a disabled entry also replaces the global and built-in
entry with that name. An untrusted project ignores its own `lsp.json` and cannot resolve a
server from the project's `node_modules/.bin`. When the portable agent directory is inside the
project, its `lsp.json` is treated as project-owned and is ignored until the project is trusted.

The configuration is JSON with a `servers` object:

```json
{
  "servers": {
    "typescript": {
      "command": ["typescript-language-server", "--stdio"],
      "extensions": [".ts", ".tsx"],
      "languageIds": { ".ts": "typescript", ".tsx": "typescriptreact" }
    },
    "python": {
      "command": "pyright-langserver",
      "args": ["--stdio"],
      "extensions": [".py"],
      "disabled": true
    }
  }
}
```

`command` can be a string or an argv-style array. `args`, `extensions`, `languageIds`, `env`,
`cwd`, `initializationOptions`, `startupTimeoutMs`, and `requestTimeoutMs` are optional. A
server with `disabled: true` is not started. Samantha does not install language servers; in a
trusted project the command can come from `PATH` or the project's `node_modules/.bin`, while an
untrusted project can only use an absolute path or a command from an absolute `PATH` entry.
The built-in TypeScript, Python, Go, and Rust commands are only fallbacks and are never started
before a matching query. `workspaceSymbols` uses the first configured server by default; pass
the `server` option to select a different configured server.

## Status line

The `statusLine` setting names a shell command whose first line of output is shown in the status
bar. It runs in the project directory after every turn, so it shows the current state:

```json
{
  "statusLine": "git branch --show-current"
}
```

Run `/statusline` to see the command and its output, or `/statusline <command>` to test one and
save it. The command runs in the same shell as the `bash` tool, so it is written the same way on
every platform.

The command is saved in `settings.json` of the agent directory, next to the other settings of this
configuration, and the session reloads the settings after saving it.

## Rewind

`/rewind` restores the files the session changed to their state at an earlier user message, and
can move the conversation back to that message too. Pick the message from the list, then choose
`Files and conversation`, `Conversation only`, or `Files only`.

Before an `edit`, `write`, or `patch` changes a file, the extension copies the file aside. A
checkpoint is opened for every user message and records the version of every tracked file at that
moment, so rewinding to a message undoes everything the reply did to those files. A file created
after the checkpoint is deleted; a file deleted after it is restored. The conversation goes back
to just before the reply, and the message returns to the editor so it can be sent again.

The copies live in `checkpoints/<session id>/` inside this directory and are ignored by git. The
session keeps the last 100 checkpoints. Changes made by shell commands, by subagent processes, or
outside the session are not recorded; use git for those.

## Permissions

`permissions.json` decides what a tool call is allowed to do:

```json
{
  "rules": [
    { "tool": "bash", "pattern": "git push*", "behavior": "ask" },
    { "tool": "read", "pattern": ".env*", "behavior": "deny" },
    { "tool": "patch", "operation": "delete", "behavior": "ask" },
    { "tool": "write", "behavior": "allow" }
  ],
  "default": "allow",
  "externalDirectory": "ask",
  "directories": ["../shared-library"]
}
```

- `tool`: the tool name, or `*` for every tool. A rule for `bash` also covers `background_task`.
- `pattern`: for shell tools a command pattern (`git push*`, `npm:*`), for file tools a path
  pattern (`.env*`, `src/**`), for `web_fetch` a URL pattern. Without a pattern the rule covers
  every call of the tool.
- `operation`: limits a rule to one file operation of a patch: `add`, `update`, `delete`, or
  `move`. Without it the rule covers every operation.
- `behavior`: `allow`, `deny`, or `ask`. `ask` prompts the user; without an interactive UI the
  call is denied.
- `locked`: `true` marks a rule that no other rule can hide. Locked rules are decided before
  every other rule, so a broad `allow` cannot take them away. Only another locked rule of a
  higher precedence can, which is how a project relaxes one of the built-in ones.

The first matching rule decides, with two exceptions: a rule that denies is never softened by an
earlier rule that allows or asks, and a locked rule is decided before the rest. Project rules win
over the rules in the agent directory, and both win over the built-in defaults, which ask before
destructive commands, before a patch that deletes a file, and before reading credential files. Run
`/permissions` to see the rules in effect and reload them from disk. The command also reports the
rules that never apply, because an earlier rule already decides them.

### Directories outside the project

The rules say what a tool may do, not where it may work. A call that reaches outside the project
asks, even when a rule allows the tool, because a rule that allows a command does not say where
the command may run. The check covers the `cwd` of a command, the directory a command changes to
with `cd`, the path of the file tools, and every path a patch names.

- `externalDirectory`: `ask` (the default), `deny`, or `allow`.
- `directories`: the directories the agent may work in, next to the project itself. A relative
  path is resolved against the project.

A `ask` without an interactive UI denies the call. The user can approve one call or the rest of
the session, and the granted paths are remembered until the session ends.

A `patch` call is checked against the rules of the tools it stands in for, so it cannot be used
to get around a rule. Every path a patch names is checked against the `read`, `edit`, and `write`
rules: a patch reads the files it matches against, changes them, and can create or remove them. A
rule that wants to tell the operations apart uses `operation`:

| Patch operation | What it does to the path        | Rules that apply          |
| --------------- | ------------------------------- | ------------------------- |
| `add`           | The file is created.            | `read`, `edit`, `write`   |
| `update`        | The file is changed, and its content is read to match the chunks. | `read`, `edit`, `write` |
| `delete`        | The file is removed, and its content reaches the model in the diff. | `read`, `edit`, `write` |
| `move`          | The file is created at the destination. | `read`, `edit`, `write` |

## Hooks

`hooks.json` runs shell commands around the agent's work. A hook receives the event as JSON on
its standard input and answers with JSON on its standard output:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "bash", "command": "node .samantha/hooks/check-command.mjs" }],
    "PostToolUse": [{ "matcher": "*", "command": "node .samantha/hooks/audit.mjs" }],
    "UserPromptSubmit": [{ "command": "node .samantha/hooks/context.mjs" }],
    "SessionStart": [{ "command": "node .samantha/hooks/start.mjs" }],
    "Stop": [{ "command": "node .samantha/hooks/stop.mjs" }],
    "PreCompact": [{ "command": "node .samantha/hooks/compact.mjs" }],
    "SessionEnd": [{ "command": "node .samantha/hooks/end.mjs" }],
    "SubagentStop": [{ "command": "node .samantha/hooks/subagent.mjs" }],
    "TaskCreated": [{ "command": "node .samantha/hooks/tasks.mjs" }],
    "InstructionsLoaded": [{ "command": "node .samantha/hooks/instructions.mjs" }],
    "Notification": [{ "command": "node .samantha/hooks/notify.mjs" }]
  }
}
```

- `matcher`: the tool names the hook applies to. Without it, or with `*`, the hook runs for
  every tool of that event.
- `command`: the command to run in the project directory.
- `timeout`: how long the command may run, in seconds. It is 10 by default.

The answer of the command decides what happens:

```json
{ "decision": "deny", "reason": "the command is not allowed here" }
{ "decision": "ask", "reason": "this needs a human" }
{ "additionalContext": "the branch is feature/one" }
```

- `PreToolUse`: `deny` blocks the call, `ask` sends it to the user, and `additionalContext` is
  delivered to the model.
- `PostToolUse`: `additionalContext` is added to the result of the tool.
- `UserPromptSubmit`: `additionalContext` is prepended to the prompt, and `block` drops it.
- `SessionStart`: `additionalContext` is delivered to the model.
- `Stop`: `block` keeps the agent working. The hook receives `stop_hook_active` when it already
  did that once, so a hook that always blocks does not loop forever.
- `PreCompact`: `additionalContext` reaches the model right after the compaction, and `deny` or
  `block` cancels it. The hook receives the `reason` of the compaction and `will_retry`.
- `SessionEnd`: the hook runs for its side effects, with the `reason` the session ended.
- `SubagentStop`: `additionalContext` is added to the result of the subagent.
- `TaskCreated`: `additionalContext` is added to the result of the todo tool.
- `InstructionsLoaded`: the hook receives the `files` that were loaded, and `additionalContext`
  is delivered to the model.
- `Notification`: the hook receives the `message` of the notification, and `additionalContext` is
  delivered to the model.

A hook can only restrict the work: it never widens what the agent may do, and the permission
rules still decide every call it lets through. A command that exits with code 2 blocks the work
and explains itself on its standard error. A command that fails, times out, or answers with
something that is not JSON is reported and the work continues.

The payload is also written to a file whose path is in `SAMANTHA_HOOK_INPUT`, for the shells that
take the command itself from the standard input. The project file only counts when the project is
trusted, because a hook runs a command. Run `/hooks` to see the hooks in effect and reload them
from disk.

### Events between extensions

Three events travel on the extension bus, so other extensions can react to them:

- `samantha:notification`: the agent asks the user for something, with the `message` of the
  prompt. The permission gate emits it.
- `samantha:instructions_loaded`: the instruction files came into effect, with their `files`.
- `samantha:background_task_finished`: a background task ended, with its `id`, `command`, and
  `exitCode`.

## Notifications

The `notifications` extension tells the user when something needs their attention: a run that took
a while ends, a permission is asked, or a background task ends. The notification is an escape
sequence the terminal turns into a system notification, so the user can look away while the agent
works. It only writes in interactive mode.

`notifications.json` in the agent directory holds the settings:

```json
{
  "enabled": true,
  "onRunEnd": true,
  "onPermission": true,
  "onBackgroundTask": true,
  "minRunSeconds": 30
}
```

A run is only reported when it took at least `minRunSeconds`, so short answers stay quiet. Run
`/notifications` to see the settings, `/notifications on|off` to turn them on and off,
`/notifications min <seconds>` to change the threshold, and `/notifications test` to see one.

## Output styles

A style tells the agent how to answer, without changing what it may do: "explain every change",
"answer in one line", "teach me while you work". The style lives in a markdown file in `styles/`
of the agent directory or of the project, with a name and a description in its frontmatter:

```markdown
---
name: teacher
description: Explains every step
---

Explain every step of what you do, and why.
```

Run `/style` to list the styles, `/style <name>` to select one, and `/style none` to clear it. The
selection is kept in `output-style.json` in the agent directory, so the next session starts with
it. The selected style becomes the `output_style` section of the system prompt.

## Patch tool

The `patch` tool applies OpenCode-style patches: one call can change several files, and each
file can be added, updated, moved, or deleted.

```
*** Begin Patch
*** Update File: src/app.ts
@@
-old line
+new line
*** End Patch
```

The chunks have to match the current content of the file. When they do not, the error names the
closest lines, so the model can correct the patch instead of reading the file again.

## Format on write

The `format-on-write` extension runs the project's formatter after an `edit`, `write`, or
`patch`, so the file on disk is formatted even when the model did not format it. It detects
prettier, biome, oxfmt, gofmt, rustfmt, ruff, black, shfmt, and clang-format. `formatters.json`
in this directory replaces the list of formatters and can turn the extension off:

```json
{
  "enabled": true,
  "formatters": ["biome"]
}
```

On Windows the formatter is looked up as `name.cmd`, `name.exe`, `name.bat`, and only then as
`name`, because the file without an extension is the shell script npm writes next to the command
file, which Windows cannot start.

Run `/format` to format the files that changed in the session.

## Background tasks

Long running commands keep running while the agent works:

- `background_task(command, cwd?)` starts a command and returns a task id.
- `task_output(taskId)` returns the output collected so far and whether the task is still running.
- `task_stop(taskId)` stops a running task.

Output is written to `tasks/<id>.log` inside this directory. Tasks are stopped when the session
ends.

The session is told when a task ends, with the last lines of its output, so the agent does not
have to poll for it: it keeps working on what does not depend on the result and the notification
resumes it when the command is done.

## Question tool

The `question` tool asks the user something in the middle of a turn, with the options to pick
from, and the answer comes back as the result of the call:

```
question({ questions: [{ question: "Which database?", options: [{ label: "Postgres" }] }] })
```

The user can always type an answer that is not one of the options, and a question without options
is asked as free text. Without an interactive UI the call fails and the agent has to ask in plain
text.

## OpenAI-compatible providers

`/login` under **Sign in with an API key** has an **OpenAI Compatible** entry. Selecting it asks for:

- an **alias** (the provider name, e.g. `my-openai`),
- an **endpoint** (e.g. `https://api.example.com/v1`),
- an **API key**.

The endpoint's models are discovered with `GET <endpoint>/models`, and all discovered models are enabled. The provider
is written to `models.json` in the agent directory, so it survives restarts and shows up in
`/model`, and every `provider/model` is added to `enabledModels` in `settings.json`. Run the flow again with a
different alias to add another provider.

Discovery reads only what OpenAI-compatible servers actually return. OpenAI itself guarantees only
`id`, but when a server reports extra metadata it is carried through: `reasoning`, `contextWindow`
(`context_window`, `context_length`, `max_model_len`, `max_context_length`, `max_context_window`, `max_context_window_tokens`, `max_context_tokens`, `context_window_tokens`, …), `maxTokens`
(`max_output_tokens`, `max_completion_tokens`, `max_tokens`, …), `input` modalities (`text`, `image`),
`thinkingLevelMap`, `compat` (`supportsReasoningEffort`, `thinkingFormat`, `maxTokensField`,
`requiresReasoningContentOnAssistantMessages`, `supportsThinkingTokenBudget`, `thinkingTokenBudgetField`, …), and `thinking`. Unknown values are left absent; nothing is invented.

For **CLIProxyAPI**, Samantha also queries `GET <endpoint>/models?client_version=cpa`. CLIProxyAPI returns
its Codex-style `models` list with `context_window`, `max_context_window`, `max_context_length`, `max_tokens`,
`max-context-length`, `supported_reasoning_levels`, `default_reasoning_level`, and `thinking`, and Samantha
maps `none` → `off`, `xhigh`, `max`, `ultra` → `max`, etc. into `thinkingLevelMap`, with `compat.supportsReasoningEffort`
and `thinkingFormat: "openai"`. CLIProxyAPI `max-context-length` sets context; `max_tokens` sets output budget.

- **`reasoning` is no longer hardcoded `false`.** Discovered `reasoning` wins; if the server does
  not say, the model is registered as reasoning-capable so `/thinking`, `/profiles`, and subagents
  can request `off|minimal|low|medium|high|xhigh|max`. Pi clamps levels the model does not support
  (`thinkingLevelMap` `null` = unsupported; `xhigh`/`max` need an explicit map). Reasoning output is
  still separate: Pi renders `reasoning`/`reasoning_content`/`reasoning_text`/`reasoning_details`
  if the endpoint returns it.
- **`contextWindow`** is read when reported; otherwise `128000`. **`maxTokens`** `8192`. These can
  be corrected in `models.json`; Pi uses them for compaction/context accounting.
- `compat.supportsReasoningEffort` can disable `reasoning_effort` for endpoints that reject it, or
  `thinkingFormat`/`maxTokensField`/… can match the server. No change to other providers.

If the endpoint cannot be reached, the flow asks for the model id by hand. The API key is stored
locally in `models.json`, next to the rest of the configuration.

## External references

A reference is a named directory outside the project that the agent may consult: the source of a
library, the docs of a framework, another checkout of the same project. They live in
`references.json` in the agent directory, or in `.samantha/references.json` of the project:

```json
{
  "references": [
    { "name": "pi", "path": "../pi-main", "description": "The original Pi source" },
    { "name": "opencode", "path": "../opencode-dev", "description": "OpenCode source" }
  ]
}
```

The `references` extension lists them in the system prompt, so the agent knows they exist and where
they are. The read-only tools (`read`, `grep`, `find`, `ls`) may enter them without asking, because
consulting a library is not a risk. Everything that writes still goes through the external-directory
check, so a reference is never a license to write there. Run `/references` to see them and reload
them from disk.

## Nested instructions

The core loads the instruction file (`AGENTS.md`, `CLAUDE.md`) of the working directory and of its
ancestors when the session starts. The `nested-instructions` extension sends the instruction file
of the directories the agent enters while it works, so a file that is read in a subdirectory with
its own instructions gets them too. The same file is only sent once, and files outside the project
are ignored.

## Instruction files

The `instructions` extension loads the instruction files the core does not read:

- **The personal file of a directory** (`AGENTS.local.md`, `CLAUDE.local.md`), the instructions a
  user keeps out of the repository. The first one found in a directory wins.
- **The rules of a directory** (`.samantha/rules/*.md` and `.claude/rules/*.md`, also in
  subdirectories). A rule without a `paths` frontmatter always applies and joins the project
  context of the system prompt.

```markdown
---
paths:
  - src/**
---

Use hooks in components, never in the pages.
```

A rule with a `paths` frontmatter applies only to the files it names. It waits until the agent
touches one of them, and then arrives as a message, the same way the nested instructions do. The
patterns are matched against the path relative to the project and to the directory of the rule, so
`src/**` covers the `src` directory and everything inside it.

The instructions of the agent directory and of the ancestors of the working directory are loaded,
the same way the core loads them.

An instruction file can include another file of the project with an `@path` reference:

```markdown
See @docs/style.md for the style of this repository.
```

The reference is resolved against the directory of the file that holds it, and the content of the
included file replaces it. A reference that points outside the project and the agent directory, to
a file that does not exist, or to a file that is not text stays as it is: an instruction file must
not pull the secrets of the machine into the prompt. The files the core loads (`AGENTS.md`,
`CLAUDE.md`) can include other files too.

## Model profiles

`profiles.json` assigns a model and a thinking level to each role, following Gentle Shell's agent
model profiles. The `orchestrator` role configures the session itself, and every other role
overrides the agent file of the same name when that subagent is launched:

```json
{
  "kind": "gentle-pi.agent_model_profile",
  "version": 1,
  "name": "opensource",
  "config": {
    "orchestrator": { "model": "provider/orchestrator", "thinking": "high" },
    "explore": { "model": "provider/explore", "thinking": "medium" },
    "verification": { "model": "provider/verification", "thinking": "high" }
  }
}
```

- The profile applies when the session starts. `/profiles` opens a menu that sets the model and
  thinking level of the `orchestrator` and every subagent, choosing the model from the same
  registry `/model` shows, and writes `profiles.json`. Editing the file directly also works.
- A single-profile file is selected as it is. A store
  (`{"kind": "gentle-pi.agent_model_profiles", "version": 1, "active": "name", "profiles": {...}}`)
  applies the profile that `active` names.
- A model is written as `provider/model`, or as a model id when exactly one registered model has
  that id. A `thinking` that the model does not support is clamped by the core.
- An explicit `--model` on the command line wins over the profile.
- A subagent process ignores the `orchestrator` entry: the parent already chose its model from the
  profile's assignment for that agent.
- A role that names no agent, or a value that is not a usable model or thinking level, is ignored;
  the file is meant to be portable between agents.

An exported profile from Gentle AI can be dropped in unchanged. The example uses Samantha's agent
names; a Gentle Shell profile that routes its own agent names still works for `orchestrator` and
for any role whose name matches.

## Subagents

A subagent is a separate Samantha process with its own context window. The agent files live in
`agents/` of the agent directory, and their frontmatter decides how they run:

```markdown
---
name: reviewer
description: Reviews a change
tools: read, grep, find, ls
model: sonnet
thinking: high
---

Review the change and report what is wrong with it.
```

- `model`: the model the subagent runs on. Without it, or with `inherit`, the subagent runs on the
  model of the session that spawned it.
- `thinking`: the thinking level the subagent runs with. Without it, it runs with the level of the
  parent session, also when it brought its own model.

The parent sees the last actions of the subagent while it runs, so a long task shows its progress
instead of waiting in silence. The command `/subagents` lists the runs of the session, with their
status, their model and what they cost.

A model profile assigns `gentle-ai-explore` or `gentle-ai-verify`, for example, the same names the
Gentle AI profile uses; the `subagent` tool resolves `agent` against these files, and the profile's
per-role assignment applies to the matching name.

### Delegation discipline

The system prompt tells the parent when to delegate and when not to, following the orchestration
rules of Gentle Shell:

- Delegate only for a reason: the work is independent and needs several minutes, or understanding
  it costs more than one read batch or three lookups. Never delegate to save effort.
- A handoff is bounded: about 2k tokens, with `path:line` evidence, and never the file contents.
- After parallel subagents finish, the parent runs one full-suite check to catch the seams.
- The parent re-runs one of the commands a subagent reports before trusting its result.

The agent files carry the same discipline: `explore` returns a bounded handoff with `path:line`
evidence, `general-purpose` keeps the exact allowed edit surfaces and the worker safety rules, and
`verification` adds the parent spot check, the seam check after parallel work, and a differential
check against the previous code for every behavior the change touches.

### Orchestration assets

`assets/` holds the orchestration prompts adapted from Gentle Shell:

- `orchestrator-delegation.md`: the delegation card the parent reads. The `subagent` extension
  loads it into the system prompt, with an inline fallback when the file is missing, so the rules
  can be edited without touching code.
- `orchestrator-writer.md`: the writer handoff contract, referenced from `general-purpose.md`.
- `orchestrator-verification.md`: the verification contract, referenced from `verification.md`.

### Background subagents

Pass `background: true` to run a subagent without waiting for it. The tool returns a task id at
once, so the parent can keep working:

```
subagent({ agent: "explore", task: "Find where the sessions are written", background: true })
```

- `subagent_output({ taskId: "subagent-1" })` reads the result. It waits up to 60 seconds by
  default; `waitSeconds: 0` returns at once. Reading a result marks it as seen.
- `subagent_stop({ taskId: "subagent-1" })` stops a subagent that is still running.

When a background subagent ends, its result reaches the parent at the next turn boundary. A result
the parent already read through `subagent_output` is not replayed, and a result older than 90
seconds arrives as a compact notice instead of the full report, so a late completion does not
re-enter the conversation with stale content. The background tasks stop when the session ends.

### Talking to the parent

A background subagent can talk to its parent while it runs, over the IPC channel of its process:

- `notify_parent(message)`: tells the parent something, without waiting for an answer. The parent
  reads it at its next turn boundary.
- `query_parent(question)`: asks the parent a question and waits for the answer.
- `subagent_reply({ taskId, requestId, answer })`: how the parent answers a question.
- `subagent_steer({ taskId, message })`: how the parent redirects a running subagent: a different
  directory, a narrower scope, or information it did not have. The child reads it at its next turn
  boundary.

Messages are bounded (8 KiB), correlated (`n1`, `q1`, `s1`), and limited in flight (8
notifications, 4 queries). A query that is not answered in 120 seconds expires: the child reads a
bounded error and keeps working on what does not depend on the answer. A notification older than
90 seconds is dropped, and the messages of a task that already ended are invalidated, so nothing
late reaches the parent after its task is done.

The `parent-messaging` extension only registers its tools when `SAMANTHA_PARENT_IPC=1`, which the
parent sets when it spawns a background subagent, so the tools never show up in a session that has
nobody to talk to.

## Working directory

The shell tools take a `cwd` parameter to run a command in another directory:

```
bash({ command: "npm test", cwd: "packages/coding-agent" })
```

It is resolved against the working directory of the session, and it replaces the `cd` the prompt
asks the agent to avoid.
