# Samantha

**Samantha** is a coding agent harness: an interactive CLI that reads, edits, and runs code with you. It is a fork of [Pi](https://github.com/earendil-works/pi) that keeps Pi's core almost untouched and adds a self-contained **extension layer** in `.samantha/extensions/`, plus a **portable configuration** that travels with the project. Most features do not touch core packages, so upstream changes stay easy to merge.

**Language**: [English](README.md) · [Español](README.es.md)

---

## What it is

- **Coding agent harness** built on Pi (`packages/coding-agent`, `packages/ai`, `packages/tui`, …). `Samantha.cmd` runs it from this checkout on Windows; `pi-test.bat` is the underlying launcher. `SAMANTHA_CODING_AGENT_DIR` overrides the config location.
- **Portable configuration**: everything Samantha needs lives in `.samantha/`. Settings, extensions, subagents, skills, prompts, orchestration assets, hooks, permissions, references, model profiles, and the system prompt travel with the repository. Runtime state (credentials `auth.json`, `models.json`, `models-store.json`, `trust.json`, sessions, checkpoints, memory, task logs, worktrees, logs, …) is ignored by git. See [`.samantha/README.md`](.samantha/README.md).
- **Extensions, not core patches**: capabilities are extensions; `.samantha/extensions/*/index.ts`. `Samantha.cmd` loads one portable copy with `--no-extensions --extension <.samantha>` plus built-ins `llama.cpp`, `codemode`, `tool-search`, `mcp`, so a `.samantha` in a worktree does not register everything twice.

## Coding tools

- `read`, `edit`, `write`, `grep`, `find`, `ls`, `bash`, `powershell`.
- **`patch`**: multi-file patches with add, update, move, delete.
- **Format on write** (`.samantha/formatters.json`); **`npm run check`** = lint + format + typecheck (not tests); tests run with `./test.sh`, never `npm test`.
- **Tool output** spilling, **path suggestions**, **nested instructions**, **instruction files** with `@path` includes (safe: no escaping outside project/agent dir), **LSP**, **web-fetch**, **web-search**, **codemode**, **MCP**, **llama.cpp**.
- **Chrome DevTools MCP** (`.samantha/extensions/chrome-devtools.ts`): registers `chrome-devtools`, runs `npx -y chrome-devtools-mcp@1.15.0 --no-usage-statistics`. Auto-detects Google Chrome, Chrome for Testing, Chromium, Edge, Brave, Vivaldi, Opera, Arc (Chromium-family) on Windows/macOS/Linux; passes `--executablePath`. Official upstream support is Google Chrome + Chrome for Testing; other Chromium-family browsers may work. **Firefox/Safari unsupported.** Overrides: `SAMANTHA_BROWSER_PATH`, `SAMANTHA_BROWSER_URL`, `SAMANTHA_WS_ENDPOINT`. Without a supported browser or override, only this extension fails with setup guidance.
- **Git commands**, **worktrees**, **background tasks** (`background_task`, `task_output`, `task_stop`), **rewind/checkpoints**, **memory**, **todo**, **question**, **statusline**, **notifications**, **output styles**, **`skill`**, **plan/plan-execute**, **format**.

## Permissions and safety

- `allow` / `deny` / `ask` rules per tool and pattern in `.samantha/permissions.json`.
- **Locked rules** no broad `allow` can hide; **shadowed-rule detection**; **external-directory control** with per-session grants; **hooks can only restrict, never widen** permissions; project hooks only in trusted projects.
- No `any`; no inline imports; English artifacts by default; no secrets committed; no destructive git.

## Hooks

Shell commands around the agent's work in `.samantha/hooks.json`. Events: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, `PreCompact`, `SessionEnd`, `SubagentStop`, `TaskCreated`, `InstructionsLoaded`, `Notification`. Hooks receive JSON on stdin; project hooks only when trusted; `/hooks`.

## Subagents

- A subagent is a separate Samantha process with its own context. Agent files in `.samantha/agents/<name>.md`, frontmatter `name`, `description`, optional `tools`, `model`, `thinking`.
- `subagent` tool: single, parallel `tasks`, `chain`, `agent`, `task`, `cwd`, `agentScope`, `background`, `confirmProjectAgents`. `subagent_output`, `subagent_stop`, `subagent_steer`, `subagent_reply`.
- **Background** runs with a completion queue + turn-boundary delivery; child↔parent messaging `notify_parent`, `query_parent`, `subagent_reply`, `subagent_steer`, deadlines; `SAMANTHA_PARENT_IPC`; child marked `SAMANTHA_SUBAGENT=1`.
- **Delegation discipline** from Gentle Shell; `.samantha/assets/orchestrator-delegation.md`, `orchestrator-writer.md`, `orchestrator-verification.md`.
- **14 agents**: Samantha's `explore`, `general-purpose`, `plan`, `verification`, plus adapted Gentle Shell agents `gentle-ai-explore`, `gentle-ai-verify`, `gentle-ai-worker`, `jd-judge-a`, `jd-judge-b`, `jd-fix-agent`, `review-risk`, `review-readability`, `review-reliability`, `review-resilience`.
- **Not copied verbatim**: adapted to Samantha tools/flow; no `RDD`, `ODD`, `mem_*`, `codegraph`, `gentle_review`, `gentle_review_scope`, `subagent_*`, `graph-v1`, `compact-v2`, in-process `review-refuter`/`review-validator`, or `sdd-*` without source `.md`.

## `/goal`

Keep working until an objective is met, adapted from OpenCode `GoalPlugin`, Claude Code `Stop` + tasks, and Gentle Shell `orchestrator`/`verification`.

- `/goal <objective> | pause | resume | clear | organic | full-delegation`; no args `status`; objective is user data in `<untrusted_objective>`.
- `.samantha/extensions/goal`. `agent_before_settle` Stop-style; `agent_settled`.
- Non-tooling reviewer `ctx.modelRegistry.complete`, `reasoning:off`, `toolChoice:none`, verdict `done|continue|blocked|paused|wait`, `reason`, `next_step`. Not assistant claim.
- `kickoff`, `continuation`, `context` reminder. `MAX_OBJECTIVE 4000`, `MAX_ROUNDS 50`, `MAX_STALLS 3`. `sameReason`, `usedTools`, `replaceGoal`. `pause`/`resume`. `wait`.
- `.samantha/goals/<session>.json`, `boot`, ignored `goals/`. `WAIT_LIMIT 30m`, `wait` timer, `watch`/`touch`, `agent_start`, `message_*`, `agent_settled`, `session_compact`, `session_shutdown`. `isContextOverflow` retry once + `compaction`, `firstKeptEntryId`, `compacted`. `orchestratorMode organic|full-delegation` goal-local + `<goal_orchestrator_mode>`, simplified `full-delegation`, not `profiles.json`, no Claude `Task*`, RDD/ODD.

## Model profiles (`profiles.json` + `/profiles`)

Set the AI model that `/model` lists **and the thinking level for the `orchestrator` and for every agent**.

- File **`.samantha/profiles.json`** (not `profile.js`), read/written by `profiles`. Not gentle-pi `~/.pi/gentle-ai/profiles.json`; format-compatible.
- Assignment `{ "model": "provider/model" | "inherit", "thinking": "off|minimal|low|medium|high|xhigh|max" }`, either key optional.
- Roles: **`orchestrator`** reserved for the session itself + any agent `name`. `orchestrator` is not a subagent; `orchestrator.model: "inherit"` does not change the session model; `inherit` for an agent = parent model.
- Precedence: profile > agent frontmatter > parent session. `orchestrator` `model` then `thinking` (clamped to model capabilities). Unknown role or invalid value is ignored; model ref `provider/model` or unambiguous id; `/model` registry must have it.
- **Accepted formats**: `gentle-pi.agent_model_profile`; `gentle-pi.agent_model_profiles` with `active`; `{ "profiles": {...}, "active": "..." }`.
- **Applied automatically** on `session_start`; no `/profile`. `/profiles` (plural) is a **menu to edit**, not what applies it. `/profiles` → pick profile → per role set model + thinking → **Save and apply** / **Cancel**. Save writes `profiles.json`, marks `active`, re-applies `orchestrator`; subagents read the file at dispatch; Cancel writes nothing.
- **CLI `--model` explicit wins** at session start. A child subagent (`SAMANTHA_SUBAGENT=1`) ignores `orchestrator`. An explicit `--model` passed by `subagent` is the parent's choice. Editing `profiles.json` directly also works.
- `/profile` does not exist. `/profiles` reads `.samantha/profiles.json`. In Gentle Shell, `/gentle:profiles`, not `/profile`.

## Orchestration prompt

- Official system prompt `.samantha/system-prompt.md`; `system-prompt` extension.
- **`<orchestrator>`** section, concise adaptation of Gentle Shell `orchestrator.md`: task size `small`/`large`, *resume test*, high-risk list, *does this inflate parent context*, `## Allowed edit surfaces`, triggers (Ask, Evidence-budget, Verification, Track, Writer, Incident, Context backstop), `subagent*`, `todo`, `background_task`, `worktree`, `orchestrator-*.md`, `profiles.json`, `orchestrator`, no commits unless asked, disjoint surfaces/worktrees, human control.
- Samantha always-active **senior architect** `<persona>`, `<language_and_artifacts>`, `<response_discipline>`, `<skill_loading>`, `<system>`, `<doing_tasks>`, `<following_conventions>`, `<executing_actions>`, `<proactiveness>`, `<using_your_tools>`, `<tone_and_style>`, `<output_efficiency>`, `<docs>`; `{tool_hints}`.
- Subagents aren't inside `system-prompt.md`; separate `.samantha/agents/*.md`. `sections.subagents` lists agents + effective model.

## Providers, models, and OpenAI-compatible endpoints

- **OpenAI Compatible** in **`/login`** under API key (not `/openai-compatible`): alias, endpoint `http(s)`, API key; `createProvider` + `auth.apiKey.login`; `GET <endpoint>/models`; all discovered models enabled; written to `.samantha/models.json`; `enabledModels`; survives restarts; `/model`, `/profiles`. API key stored locally, not committed. No `nvidia` key.
- **Thinking + context are honored for OpenAI Compatible** without changing other providers. `reasoning` no longer hardcoded `false`: discovered `reasoning`, `supports_reasoning`, `supports_thinking`, or `supportsReasoning`; default permissive; `thinkingLevelMap`; `compat.supportsReasoningEffort`, `thinkingFormat`, `maxTokensField`, `requiresReasoningContentOnAssistantMessages`, `supportsThinkingTokenBudget`, `thinkingTokenBudgetField`; `compat.supportsReasoningEffort:false`. CLIProxyAPI `GET <endpoint>/models?client_version=cpa`, `max_context_window`, `max_context_window_tokens`, `max-context-length`, `max_tokens`, `supported_reasoning_levels`, `default_reasoning_level`, `thinking`. `/thinking`, `/profiles`, subagents. Reasoning output uses `reasoning`, `reasoning_content`, `reasoning_text`, `reasoning_details`, … if returned.
- **Context window**: `contextWindow`, `context_window`, `contextLength`, `context_length`, `max_model_len`, `max_context_length`, `max_context_window`, `max_context_window_tokens`, `max_context_tokens`, `context_window_tokens`, …; `maxTokens`, `maxOutputTokens`, `max_output_tokens`, `max_completion_tokens`, `max_tokens`, …; `input`/`input_modalities`. Fallback `contextWindow:128000`, `maxTokens:8192`, `input:["text"]`. Correct in `models.json`. Unknown not invented. `packages/ai` changes are limited to Pi 1.6.0 ports, generated catalogs, and `gpt-6.2-*` models. Full details: [`.samantha/README.md`](.samantha/README.md).

## Thinking display

- **`/thinking` unchanged** (`off|minimal|low|medium|high|xhigh|max`; not show/hide).
- OpenCode-style reasoning block in `assistant-message.ts`: `+` collapsed / `-` expanded; clickable; `Thinking` streaming, `Thought` done; `reasoningSummary` `**title**`; `reasoningContent` removes `[REDACTED]`; `thinkingText` color (`dark`/`light`); italic body. `hideThinkingBlock`, `hiddenThinkingLabel`. No `/thinking` command change, no `SplitBorder`, no duration.

## Skills

**16 skills** in `.samantha/skills/`, ported/adapted incl. `skillify`, `security-review`, `security-audit`, `update-config`, `debug`, `comment-writer`, `work-unit-commits`, `cognitive-doc-design`, `issue-creation`, `branch-pr`, `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use`, `reverse-any-video`, `style-sampling`. `skill`. `skill_loading`.

## Main commands

| Command | What it does |
|---|---|
| `/login` | Connect a provider, including **OpenAI Compatible** |
| `/model` | Choose the model |
| `/profiles` | Set model + thinking for `orchestrator` and each agent; write `profiles.json` |
| `/thinking` | Set thinking level |
| `/goal` | Keep working until an objective is met `[pause|resume|clear|organic|full-delegation]` |
| `/permissions` | Show and reload permission rules |
| `/hooks` | Show and reload hooks |
| `/subagents` | List subagent runs of the session |
| `/notifications` | Configure notifications |
| `/style` | Select output style |
| `/references` | Show and reload external references |
| `/rewind` | Restore files to an earlier checkpoint |

Tools added by the extension layer include `subagent`, `subagent_output`, `subagent_stop`, `subagent_reply`, `subagent_steer`, `todo`, `question`, `web_fetch`, `web_search`, `worktree`, `lsp`, `skill`, `background_task`, `task_output`, `task_stop`, `patch`.

## Portable configuration

```
.samantha/
  settings.json          default tools and session settings
  permissions.json       permission rules (optional)
  hooks.json             hooks (optional)
  references.json        external references (optional)
  profiles.json          model + thinking per role (optional)   [NOT profile.js]
  system-prompt.md       sections of the system prompt (+ <orchestrator>)
  extensions/            the extension layer (+ profiles, openai-compatible, goal)
  agents/                14 subagent definitions
  skills/                16 skills
  prompts/               /init, /simplify, /remember, /verify, /review, /plan
  assets/                orchestrator-delegation.md, orchestrator-writer.md, orchestrator-verification.md
```

Runtime state is ignored by git. Full reference: [`.samantha/README.md`](.samantha/README.md).

## Run it

```bat
Samantha.cmd
```

```bash
npm install --ignore-scripts
```

Then `/login`, choose a model with `/model`, set per-agent models with `/profiles`, and give Samantha a task. On Windows the launcher keeps everything inside `.samantha/`; `SAMANTHA_CODING_AGENT_DIR` relocates it.

**Global Windows install**: run `InstallSamantha.cmd`, choose `1) Install global`, open a new terminal, run `Samantha`. It does `npm install --ignore-scripts`, `npm run build`, creates `%LOCALAPPDATA%\Samantha\bin\Samantha.cmd` shim, adds it to USER `PATH`. Choose `2) Uninstall / remove` later: removes shim + `PATH`, not source, `.samantha`, credentials, sessions, profiles, `SAMANTHA_CODING_AGENT_DIR`. Not npm-published `samantha`.

**Global Linux install**: run `./InstallSamantha.sh`, choose `1) Install global`, open a new terminal, run `Samantha`. It does `npm install --ignore-scripts`, `npm run build`, creates `Samantha.sh`, creates a `Samantha` shim in `${XDG_DATA_HOME:-$HOME/.local/share}/Samantha/bin`, adds it to `PATH` in `~/.profile`. Overrides: `SAMANTHA_INSTALL_ROOT`, `SAMANTHA_GLOBAL_BIN_DIR`, `SAMANTHA_PROFILE`. Choose `2) Uninstall / remove` later: removes shim + `PATH`, not source, `.samantha`, credentials, sessions, profiles, `SAMANTHA_CODING_AGENT_DIR`. Not npm-published `samantha`.

## Samantha vs Pi bases, and Pi 1.5.2 → 1.6.0

- **No version bump**: Samantha remains `@earendil-works/pi-coding-agent` `1.5.2`; Pi 1.6.0 changes are merged/ported without renaming Samantha `1.5.2` as `1.6.0`.
- **Samantha 1.5.2 vs clean Pi 1.5.2**: `pi-1.5.2-base` (`v1.5.2`, `b4afdddf4`, `.pi`, no Samantha). Samantha is `@earendil-works/pi-coding-agent` `1.5.2` + `.samantha`, not Pi original. `piConfig.name Samantha`, `.samantha`, `Samantha`, `SAMANTHA_*`, `Samantha.cmd`, `InstallSamantha.cmd`.
- **Samantha changes**: `packages/*`; `patch`, `path-suggestions`, `tool-output`, `orchestrator`, `profiles`, `goal`, `orchestratorMode`, `openai-compatible`, `verification`, `subagent`, `hooks`, `permissions`, `thinking`, `todo`, `notifications`, `styles`, `references`, `rewind`, `worktree`, `memory`, `lsp`, `format-on-write`, `background-task`, `question`, `provider`, `OpenAI Compatible`. `.samantha` not copied over upstream. Hooks include `SubagentStop`.
- **Pi 1.6.0 source**: `pi-main`, `pi-1.5.2-base`. Pi 1.6.0 is not a clean no-Samantha base; Samantha `.samantha`, `/goal`, `/profiles`, `orchestrator`, `SAMANTHA_*`, `Samantha`, `.samantha/profiles.json`, `.samantha/goals`, `profiles.json`, `models.json` must be preserved.
- **Pi 1.6.0 improvements brought into Samantha**:
  - `render()` returns `readonly string[]`; `Container` caches `ChildLines`; callers must copy before modifying rendered lines.
  - Related render components updated (`assistant-message`, `bash-execution`, `model-selector`, `oauth-selector`, `scoped-models-selector`, `scroll-view`, `scroll`, `fullscreen`, `render`) where present; `.samantha` extensions are typechecked.
  - `find`/`grep` keep path patterns relative to the search directory, support `./src/*.ts`, `**/src/*.ts`, do not escape above `path`, and preserve Samantha `ToolOutputSpill`, `fullOutputPath`, `truncate`, `output`.
  - Session/agent hooks remain compatible: `session_start`, `session_shutdown`, `agent_before_settle`, `agent_settled`, `session_compact`, `session_compact_failed`, `session_tree`, `context`, `compaction`, `aborted`, `withSession`, `ctx.sessionManager`. No `session`, `session.deleted`, `SessionIdleBackground`, `ctx.session`, `ctx.event`, `stop_hook_active`, `SubagentStop` in Pi-main.
  - MCP/tool search remains: `tool_search`, `mcp_servers`, `subagent_*`. No `mem_*`, `ScheduleCronTool`.
  - `@earendil-works/pi-coding-agent` `undici` stays `8.12.4`.
  - `gpt-6.2-astra` and `gpt-6.2-sol` are available on `openai-codex`; Pi 1.6.0 `OPENAI_STANDARD_COSTS`, `OPENAI_TOOL_SEARCH_MODEL_IDS`; no `nan`. Samantha `Qwen`, `llama.cpp`, `orchestrator`, `thinking`, `/thinking`, `/goal`, `/profiles` remain.
- **To merge 1.5.2 → 1.6.0**: 3-way merge `pi-1.5.2-base` + Samantha + `pi-main`; **not version bump**. Preserve Samantha + `.samantha`. `npm run check`, `samantha-*`, smoke. no `git checkout .`, `git clean`, `git reset`, `git stash`, `git add -A`, `--no-verify`, no force. `npm install --ignore-scripts`.
- Bases: `pi-1.5.2-base`, `pi-main`, `pi-agent`.

## Development

```bash
npm install --ignore-scripts   # no lifecycle scripts
npm run check                  # lint, format, typecheck (not tests); fix all output
./test.sh                      # tests, packages/*; specific tests per package root
                               # never `npm test`, never full vitest, no real provider keys/e2e
```

## Validation

`npm run check` clean. `samantha-*.test.ts` **306 passed**; `samantha-goal` **3**; `samantha-openai-compatible` **7**; profiles **11**; `assistant-message` **15**; system/orchestrator **28**. No `npm test`. Committed/pushed when requested.

---

*Samantha builds on Pi. Fork license and notices retained.*
