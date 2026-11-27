# Samantha

Samantha is a coding agent harness: an interactive CLI that reads, edits, and runs code with you. It is a fork of [Pi](https://github.com/earendil-works/pi) with a large extension layer of its own: permissions, subagents, hooks, orchestration prompts, and a portable configuration that travels with the project.

Samantha keeps Pi's core almost untouched and puts the new capabilities in extensions, so upstream changes stay easy to merge.

## What it does

- **Coding tools**: read, edit, write, grep, find, ls, bash, patch (multi-file patches with add, update, move, and delete).
- **Permissions**: `allow`/`deny`/`ask` rules per tool and pattern, locked rules no broad `allow` can hide, shadowed-rule detection, and external-directory control with per-session grants.
- **Subagents**: isolated processes with their own model and thinking level, background runs with a completion queue, child-to-parent messaging with deadlines, and `subagent_steer` to redirect a running subagent.
- **Hooks**: shell commands around the agent's work (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, `PreCompact`, `SessionEnd`, `SubagentStop`, `TaskCreated`, `InstructionsLoaded`, `Notification`).
- **Orchestration prompts**: delegation discipline, bounded handoffs, spot checks and seam checks after parallel work, and a senior-architect persona that is always active.
- **Providers**: built-in providers plus **OpenAI Compatible** in `/login`, with alias, endpoint, and API key.
- **Utility**: notifications, output styles, external references, nested instructions, memory, LSP, worktrees, background tasks, and format-on-write.

## Run it

From this checkout:

```bat
Samantha.cmd
```

On Windows the launcher keeps configuration and sessions inside `.samantha/` next to the repository, so the setup is portable and nothing leaks into the user's global config. Set `SAMANTHA_CODING_AGENT_DIR` to put it somewhere else.

Then run `/login` to connect a provider, and give Samantha a task.

## Main commands

| Command | What it does |
|---|---|
| `/login` | Connect a provider, including **OpenAI Compatible** |
| `/model` | Choose the model |
| `/permissions` | Show and reload the permission rules |
| `/hooks` | Show and reload the hooks |
| `/subagents` | List the subagent runs of the session |
| `/notifications` | Configure notifications |
| `/style` | Select an output style |
| `/references` | Show and reload the external references |
| `/rewind` | Restore files to an earlier checkpoint |

Tools added by the extension layer include `subagent`, `subagent_output`, `subagent_stop`, `subagent_reply`, `subagent_steer`, `todo`, `question`, `web_fetch`, `web_search`, `worktree`, `lsp`, `skill`, `background_task`, `task_output`, and `task_stop`.

## Portable configuration

`.samantha/` holds the project's configuration and the extension layer:

```
.samantha/
  settings.json          default tools and session settings
  permissions.json       permission rules (optional)
  hooks.json             hooks (optional)
  references.json        external references (optional)
  system-prompt.md       the sections of the system prompt
  extensions/            the extension layer
  agents/                subagent definitions
  skills/                skills
  prompts/               prompt templates
  assets/                orchestration prompts
```

Runtime state (credentials, sessions, checkpoints, memory, task logs, trust decisions) is ignored by git. See [.samantha/README.md](.samantha/README.md) for the full configuration reference.

## Development

```bash
npm install --ignore-scripts  # Install dependencies without running lifecycle scripts
npm run check                 # Lint, format, and type check
./test.sh                     # Run tests
```

The extension layer lives in `.samantha/extensions/` and is loaded from the portable configuration, so most features do not touch the core packages.
