---
name: update-config
description: Change Samantha's configuration when the user asks to adjust settings, permissions, tools, extensions or skills. Use for requests like "always ask before X", "stop using Y", "make Z the default model".
disable-model-invocation: true
---

# Update Samantha's configuration

Samantha's configuration lives in the agent directory, next to the extensions and prompts:

```
.samantha/settings.json      session settings
.samantha/permissions.json   what the agent may do
.samantha/extensions/        the extensions themselves
.samantha/agents/            the subagents
.samantha/prompts/           the slash command templates
.samantha/skills/            the skills
```

The agent directory is whatever `SAMANTHA_CODING_AGENT_DIR` points at, and by default it is the `.samantha` folder of the project.

## How to work

1. Read the file you are about to change, with `read`.
2. Change it with `edit` for a single field, or with `write` for a rewrite. Keep the JSON valid and keep the existing keys that are not part of the request.
3. Say what you changed and how to undo it.

Never delete a key the user did not ask about. Never put secrets in `settings.json`: credentials belong in `.samantha/auth.json`, which is not tracked by git.

## settings.json

```json
{
  "defaultProvider": "nvidia",
  "defaultModel": "nvidia/minimaxai/minimax-m3.1-flash",
  "defaultThinkingLevel": "high",
  "defaultTools": ["+grep", "+find", "+ls"],
  "enabledModels": ["nvidia/model-id"],
  "enableSkillCommands": true,
  "theme": "dark"
}
```

- `defaultProvider` and `defaultModel`: the model Samantha starts with. The model id is `provider/model-id`.
- `defaultThinkingLevel`: `off`, `minimal`, `low`, `medium`, or `high`.
- `defaultTools`: plain names replace the inherited selection, `+name` adds a tool, `-name` removes one.
- `enabledModels`: the models `/model` offers. Patterns are allowed, the same as the `--models` flag.
- `enableSkillCommands`: register the skills as `/skill:name` commands.

## permissions.json

```json
{
  "rules": [
    { "tool": "bash", "pattern": "git push*", "behavior": "ask" },
    { "tool": "read", "pattern": ".env*", "behavior": "deny" },
    { "tool": "write", "behavior": "allow" }
  ],
  "default": "allow"
}
```

- `tool`: the tool name, or `*` for every tool. A rule for `bash` also covers `background_task`.
- `pattern`: for shell tools a command pattern (`git push*`, `npm:*`), for file tools a path pattern (`.env*`, `src/**`), for `web_fetch` a URL pattern. Without a pattern the rule covers every call of the tool.
- `behavior`: `allow`, `deny`, or `ask`. `ask` prompts the user; with no interactive UI the call is denied.

The first matching rule decides. Project rules win over the rules in the agent directory, and both win over the built-in defaults, which ask before destructive commands and before reading credential files.

## Extensions, agents, prompts and skills

- To change what an extension does, edit its file under `.samantha/extensions/`.
- To stop an extension, remove it from the folder or rename it so it no longer ends in `.ts`.
- A subagent is a Markdown file under `.samantha/agents/` with frontmatter `name` and `description`.
- A prompt is a Markdown file under `.samantha/prompts/` with frontmatter `description`.
- A skill is a folder under `.samantha/skills/` with a `SKILL.md` that has frontmatter `name` and `description`.

Run `/permissions` to see the rules currently in effect.
