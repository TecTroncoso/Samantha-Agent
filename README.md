# Samantha

**Samantha** is a coding agent harness: an interactive CLI that reads, edits, and runs code with you. It is a fork of [Pi](https://github.com/earendil-works/pi) that keeps Pi's core almost untouched and adds a large, self-contained **extension layer** in `.samantha/extensions/`, plus a **portable configuration** that travels with the project. Most features do not touch the core packages, so upstream changes stay easy to merge.

---

## English

### What it is

- **Coding agent harness** built on Pi (`packages/coding-agent`, `packages/ai`, `packages/tui`, …). `Samantha.cmd` runs it from this checkout on Windows; `pi-test.bat` is the underlying launcher. `SAMANTHA_CODING_AGENT_DIR` overrides the config location.
- **Portable configuration**: everything Samantha needs lives in `.samantha/`. Settings, extensions, subagents, skills, prompts, orchestration assets, hooks, permissions, references, model profiles, and the system prompt travel with the repository. Runtime state (credentials `auth.json`, `models.json`, `models-store.json`, `trust.json`, sessions, checkpoints, memory, task logs, worktrees, logs, …) is ignored by git. See [`.samantha/README.md`](.samantha/README.md).
- **Extensions, not core patches**: capabilities are extensions; `.samantha/extensions/*/index.ts`. `Samantha.cmd` loads one portable copy with `--no-extensions --extension <.samantha>` plus built-ins `llama.cpp`, `codemode`, `tool-search`, `mcp`, so a `.samantha` in a worktree does not register everything twice.

### Coding tools

- `read`, `edit`, `write`, `grep`, `find`, `ls`, `bash`, `powershell`, `ls`.
- **`patch`**: multi-file patches with add, update, move, delete.
- **Format on write** (`.samantha/formatters.json`), **`npm run check`** = lint + format + typecheck (not tests); tests run with `./test.sh`, never `npm test`.
- **Tool output** spilling, **path suggestions**, **nested instructions**, **instruction files** with `@path` includes (safe: no escaping outside project/agent dir), **LSP**, **web-fetch**, **web-search**, **codemode**, **MCP**, **llama.cpp**.
- **Git commands** (`/commit`, `/security-review`, …), **worktrees**, **background tasks** (`background_task`, `task_output`, `task_stop`), **rewind/checkpoints**, **memory**, **todo**, **question**, **statusline**, **notifications**, **output styles**, **`skill`**, **`plan`/`plan-execute`**, **`format`**.

### Permissions and safety

- `allow` / `deny` / `ask` rules per tool and pattern in `.samantha/permissions.json`.
- **Locked rules** no broad `allow` can hide; **shadowed-rule detection**; **external-directory control** with per-session grants; **hooks can only restrict, never widen** permissions; project hooks only in trusted projects.
- No `any`; no inline imports; English artifacts; no secrets committed; no destructive git.

### Hooks

Shell commands around the agent's work in `.samantha/hooks.json`. Events: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, `PreCompact`, `SessionEnd`, `SubagentStop`, `TaskCreated`, `InstructionsLoaded`, `Notification`. Hooks receive JSON on stdin; project hooks only when trusted; `/hooks`.

### Subagents

- A subagent is a separate Samantha process with its own context. Agent files in `.samantha/agents/<name>.md`, frontmatter `name`, `description`, optional `tools`, `model`, `thinking`.
- `subagent` tool: single, parallel `tasks`, `chain`, `agent`, `task`, `cwd`, `agentScope`, `background`, `confirmProjectAgents`. `subagent_output`, `subagent_stop`, `subagent_steer`, `subagent_reply`.
- **Background** runs with a completion queue + turn-boundary delivery; child↔parent messaging `notify_parent`, `query_parent`, `subagent_reply`, `subagent_steer`, deadlines; `SAMANTHA_PARENT_IPC`; child marked `SAMANTHA_SUBAGENT=1`.
- **Delegation discipline** from Gentle Shell; `.samantha/assets/orchestrator-delegation.md`, `orchestrator-writer.md`, `orchestrator-verification.md`.
- **14 agents**: Samantha's `explore`, `general-purpose`, `plan`, `verification`, plus adapted Gentle Shell agents `gentle-ai-explore`, `gentle-ai-verify`, `gentle-ai-worker`, `jd-judge-a`, `jd-judge-b`, `jd-fix-agent`, `review-risk`, `review-readability`, `review-reliability`, `review-resilience`.
- **Not copied verbatim**: adapted to Samantha tools/flow; no `RDD`, `ODD`, `mem_*`, `codegraph`, `gentle_review`, `gentle_review_scope`, `subagent_*`, `graph-v1`, `compact-v2`, in-process `review-refuter`/`review-validator`, or `sdd-*` (no source `.md` in the Gentle Shell snapshot).

### Model profiles (`profiles.json` + `/profiles`)

Set the AI model that `/model` lists **and the thinking level for the `orchestrator` and for every agent**.

- File **`.samantha/profiles.json`** (not `profile.js`), read/written by `profiles`. Not gentle-pi `~/.pi/gentle-ai/profiles.json`; format-compatible.
- Assignment `{ "model": "provider/model" | "inherit", "thinking": "off|minimal|low|medium|high|xhigh|max" }`, either key optional.
- Roles: **`orchestrator`** reserved for the session itself + any agent `name`. `orchestrator` is not a subagent; `orchestrator.model: "inherit"` does not change the session model; `inherit` for an agent = parent model.
- Precedence: profile > agent frontmatter > parent session. `orchestrator` `model` then `thinking` (clamped to model capabilities). Unknown role or invalid value is ignored; model ref `provider/model` or unambiguous id; `/model` registry must have it; `nan/...` needs that provider.
- **Accepted formats**:
  - `{ "kind": "gentle-pi.agent_model_profile", "version": 1, "name": "...", "config": {...} }` (single, auto-selected; e.g. your `opensource` shape).
  - `{ "kind": "gentle-pi.agent_model_profiles", "version": 1, "active": "...", "profiles": { name: {...} } }`.
  - `{ "profiles": {...}, "active": "..." }`.
- **Applied automatically** on `session_start`; no `/profile`. `/profiles` (plural) is a **menu to edit**, not what applies it. `/profiles` → pick profile → per role set model (`Keep current`, `Leave model unset`, `inherit`, `provider/id` from `getAvailable()` i.e. `/model`) + thinking → **Save and apply** / **Cancel**. Save writes `profiles.json`, marks `active`, re-applies `orchestrator`; subagents read the file at dispatch; Cancel writes nothing. `/profiles` itself reads `.samantha/profiles.json`.
- **CLI `--model` explicit wins** at session start. A child subagent (`SAMANTHA_SUBAGENT=1`) ignores `orchestrator`. An explicit `--model` passed by `subagent` is the parent's choice. Editing `profiles.json` directly also works.
- **`/profile` does not exist.** In Gentle Shell, `/gentle:profiles`, not `/profile`; Samantha uses `/profiles` only for editing.

### Orchestration prompt

- Official system prompt `.samantha/system-prompt.md`; `system-prompt` extension. **`<orchestrator>`** section (concise adaptation of Gentle Shell `orchestrator.md`): task size `small`/`large`, *resume test*, high-risk list, *does this inflate parent context*, `## Allowed edit surfaces`, triggers (Ask, Evidence-budget, Verification, Track, Writer, Incident, Context backstop), `subagent*` tools, `todo`, `background_task`, `worktree`, `orchestrator-*.md`, `profiles.json`, `orchestrator`, no commits unless asked, disjoint surfaces/worktrees, human control. Samantha also always-active **senior architect** `<persona>`, `<language_and_artifacts>`, `<response_discipline>`, `<skill_loading>`, `<system>`, `<doing_tasks>`, `<following_conventions>`, `<executing_actions>`, `<proactiveness>`, `<using_your_tools>`, `<tone_and_style>`, `<output_efficiency>`, `<docs>`; `{tool_hints}`.
- Subagents aren't inside `system-prompt.md`; they're separate `.samantha/agents/*.md`. `sections.subagents` lists agents + effective model.

### Skills and providers

- **16 skills** in `.samantha/skills/`, ported/adapted incl. `skillify`, `security-review`, `security-audit` (Cloudflare), `update-config`, `debug`, `comment-writer`, `work-unit-commits`, `cognitive-doc-design`, `issue-creation`, `branch-pr`, `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use`, `reverse-any-video`, `style-sampling`. `skill`, `/skills`.
- Providers + **OpenAI Compatible** in **`/login`** (not `/openai-compatible`; `createProvider` + `auth.apiKey.login`, model discovery, `models.json`; no `nvidia` key). `/model`, `/profiles`.
- `Samantha.cmd` keeps `.samantha/`, nothing leaks; `SAMANTHA_CODING_AGENT_DIR`.

### Main commands

| Command | What it does |
|---|---|
| `/login` | Connect a provider, including **OpenAI Compatible** |
| `/model` | Choose the model |
| `/profiles` | Set model + thinking for `orchestrator` and each agent; write `profiles.json` |
| `/permissions` | Show and reload permission rules |
| `/hooks` | Show and reload hooks |
| `/subagents` | List subagent runs of the session |
| `/notifications` | Configure notifications |
| `/style` | Select output style |
| `/references` | Show and reload external references |
| `/rewind` | Restore files to an earlier checkpoint |

Tools added by the extension layer include `subagent`, `subagent_output`, `subagent_stop`, `subagent_reply`, `subagent_steer`, `todo`, `question`, `web_fetch`, `web_search`, `worktree`, `lsp`, `skill`, `background_task`, `task_output`, `task_stop`, `patch`.

### Portable configuration

```
.samantha/
  settings.json          default tools and session settings
  permissions.json       permission rules (optional)
  hooks.json             hooks (optional)
  references.json        external references (optional)
  profiles.json          model + thinking per role (optional)   [NOT profile.js]
  system-prompt.md       sections of the system prompt (+ <orchestrator>)
  extensions/            the extension layer (+ profiles)
  agents/                14 subagent definitions
  skills/                16 skills
  prompts/               /init, /simplify, /remember, /verify, /review, /plan
  assets/                orchestrator-delegation.md, orchestrator-writer.md, orchestrator-verification.md
```

Runtime state is ignored by git. Full reference: [.samantha/README.md](.samantha/README.md).

### Run it

```bat
Samantha.cmd
```

```bash
npm install --ignore-scripts
```

Then `/login`, choose a model with `/model`, set per-agent models with `/profiles`, and give Samantha a task. On Windows the launcher keeps everything inside `.samantha/`; `SAMANTHA_CODING_AGENT_DIR` relocates it.

### Development

```bash
npm install --ignore-scripts   # no lifecycle scripts
npm run check                  # lint, format, typecheck (not tests); fix all output
./test.sh                      # tests, packages/*; specific tests per package root
                               # never `npm test`, never full vitest, no real provider keys/e2e
```

### Validation

`npm run check` clean. `samantha-*.test.ts` **302 passed**; profiles **11 passed**; system/orchestrator **28 passed**; total Samantha suite as reported. Not committed/pushed unless asked.

---

## Español

### Qué es

- **Harness de agente de código** sobre Pi. `Samantha.cmd` lo ejecuta desde este checkout en Windows; `pi-test.bat` es el launcher; `SAMANTHA_CODING_AGENT_DIR` reubica la configuración.
- **Configuración portable**: todo vive en `.samantha/` y viaja con el repo. Estado de runtime (credenciales, sesiones, checkpoints, memoria, logs, worktrees, `auth.json`, `models.json`, `trust.json`, …) ignorado por git. Ver [`.samantha/README.md`](.samantha/README.md).
- **Extensiones, no parches al núcleo**: `.samantha/extensions/*/index.ts`; núcleo Pi casi intacto; `Samantha.cmd` carga una copia portable `--no-extensions --extension <.samantha>` + builtins `llama.cpp`, `codemode`, `tool-search`, `mcp`.

### Herramientas de código

- `read`, `edit`, `write`, `grep`, `find`, `ls`, `bash`, `powershell`.
- **`patch`** multiarchivo (add/update/move/delete).
- **Format on write**, `npm run check` (lint+format+tipos, no tests); tests `./test.sh`, nunca `npm test`.
- **Tool output spilling**, sugerencias de ruta, **nested instructions** + `@path`, **LSP**, **web-fetch**, **web-search**, **codemode**, **MCP**, **llama.cpp**.
- **Git**, **worktrees**, **background tasks**, **rewind/checkpoints**, **memoria**, **todo**, **question**, **statusline**, **notificaciones**, **estilos de salida**, **`skill`**, **plan/plan-execute**, **format**.

### Permisos y seguridad

- `allow`/`deny`/`ask` por tool/patrón en `.samantha/permissions.json`.
- Reglas **locked** que ningún `allow` amplio esconde; **shadowing**; control de **directorios externos** + concesiones por sesión; hooks solo pueden restringir, no ampliar; hooks de proyecto solo en proyecto confiable.
- Sin `any`, sin imports inline, artefactos en inglés, sin secretos commiteados, sin git destructivo.

### Hooks

`.samantha/hooks.json`, shell, JSON por stdin. Eventos: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, `PreCompact`, `SessionEnd`, `SubagentStop`, `TaskCreated`, `InstructionsLoaded`, `Notification`. `/hooks`.

### Subagentes

- Proceso Samantha separado, contexto propio. `.samantha/agents/<name>.md`: `name`, `description`, `tools`, `model`, `thinking`.
- Tool `subagent`: single, `tasks`, `chain`, `cwd`, `agentScope`, `background`. `subagent_output`, `subagent_stop`, `subagent_steer`, `subagent_reply`.
- **Background** + cola de finalización; mensajería hijo↔padre `notify_parent`, `query_parent`, `subagent_reply`, `subagent_steer`; `SAMANTHA_PARENT_IPC`; hijo `SAMANTHA_SUBAGENT=1`.
- Disciplina de delegación de Gentle Shell; `.samantha/assets/orchestrator-*.md`.
- **14 agentes**: `explore`, `general-purpose`, `plan`, `verification` + adaptados de Gentle Shell `gentle-ai-explore`, `gentle-ai-verify`, `gentle-ai-worker`, `jd-judge-a`, `jd-judge-b`, `jd-fix-agent`, `review-risk`, `review-readability`, `review-reliability`, `review-resilience`.
- **No copiados verbatim**: adaptados; sin `RDD`, `ODD`, `mem_*`, `codegraph`, `gentle_review`, `gentle_review_scope`, `subagent_*`, `graph-v1`, `compact-v2`, `review-refuter`/`review-validator` in-process, `sdd-*` sin fuente `.md`.

### Perfiles de modelo (`profiles.json` + `/profiles`)

Poner el modelo de IA que lista `/model` **y su nivel de thinking para el `orchestrator` y para cada agente**.

- Archivo **`.samantha/profiles.json`** (no `profile.js`), que `profiles` lee y escribe. **No** se lee `gentle-pi`; solo formato compatible.
- Asignación `{ "model": "provider/model" | "inherit", "thinking": "off|minimal|low|medium|high|xhigh|max" }`, cualquiera opcional.
- Roles: **`orchestrator`** reservado para la sesión + nombre de agente. `orchestrator` no es subagente; `orchestrator.model: "inherit"` no cambia el modelo; `inherit` agente = modelo del padre.
- Precedencia perfil > frontmatter agente > padre. `orchestrator` `model` luego `thinking` (recortado). Rol desconocido o valor inválido se ignora; `provider/model` o id inequívoco; registro `/model`; `nan/...` requiere ese proveedor.
- **Formatos**: `gentle-pi.agent_model_profile` (único, auto-seleccionado; p. ej. tu `opensource`); `gentle-pi.agent_model_profiles` con `active`; `{ "profiles": {...}, "active": ... }`.
- **Aplicado automáticamente** en `session_start`. **No `/profile`.** `/profiles` (plural) = menú para **editar**. `/profiles` → perfil → por rol modelo (`Keep current`, `Leave model unset`, `inherit`, `provider/id` de `getAvailable()` i.e. `/model`) + thinking → **Save and apply**/`Cancel`. Escribe `profiles.json`, `active`, reaplica `orchestrator`; subagentes leen al lanzarse; Cancel no escribe. `/profiles` lee `.samantha/profiles.json`.
- **CLI `--model` explícito gana** al iniciar; hijo `SAMANTHA_SUBAGENT=1` ignora `orchestrator`; el `--model` que pasa `subagent` es la elección del padre. Editar a mano también.
- `/profile` no existe. Gentle Shell `/gentle:profiles`, no `/profile`.

### Prompt de orquestador

- `.samantha/system-prompt.md`; extensión `system-prompt`. Sección **`<orchestrator>`** (versión concisa de Gentle Shell `orchestrator.md`): tamaño small/large + *resume test*, riesgo alto, *no infla contexto del padre*, `## Allowed edit surfaces`, disparadores (Ask, Evidence-budget, Verification, Track, Writer, Incident, Context backstop), `subagent*`, `todo`, `background_task`, `worktree`, `orchestrator-*.md`, `profiles.json`, `orchestrator`, sin commits salvo pidas, superficies disjuntas/worktrees, control humano. `<persona>` **arquitecto senior siempre activo** + `<language_and_artifacts>`, `<response_discipline>`, `<skill_loading>`, etc. `{tool_hints}`.
- Subagentes no están en `system-prompt.md`; son `.samantha/agents/*.md`. `sections.subagents` lista agentes + modelo efectivo.

### Skills y proveedores

- **16 skills** `.samantha/skills/`, incl. `skillify`, `security-review`, `security-audit`, `update-config`, `debug`, `comment-writer`, `work-unit-commits`, `cognitive-doc-design`, `issue-creation`, `branch-pr`, `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use`, `reverse-any-video`, `style-sampling`.
- Proveedores + **OpenAI Compatible** en **`/login`** (no `/openai-compatible`; `createProvider` + `auth.apiKey.login`, descubrimiento, `models.json`; sin clave nvidia). `/model`, `/profiles`.
- `Samantha.cmd`, `.samantha/`, `SAMANTHA_CODING_AGENT_DIR`.

### Comandos principales

| Comando | Qué hace |
|---|---|
| `/login` | Conectar proveedor, incl. **OpenAI Compatible** |
| `/model` | Elegir modelo |
| `/profiles` | Modelo + thinking de `orchestrator` y cada agente; escribir `profiles.json` |
| `/permissions` | Ver/recargar permisos |
| `/hooks` | Ver/recargar hooks |
| `/subagents` | Listar subagentes de la sesión |
| `/notifications` | Configurar notificaciones |
| `/style` | Elegir estilo de salida |
| `/references` | Ver/recargar referencias externas |
| `/rewind` | Restaurar archivos a checkpoint anterior |

### Configuración portable

`.samantha/`: `settings.json`, `permissions.json`, `hooks.json`, `references.json`, **`profiles.json`** (no `profile.js`), `system-prompt.md` (+`<orchestrator>`), `extensions/` (+`profiles`), `agents/` (14), `skills/` (16), `prompts/`, `assets/`. Runtime ignorado por git. Referencia: [.samantha/README.md](.samantha/README.md).

### Ejecutar

```bat
Samantha.cmd
```

```bash
npm install --ignore-scripts
```

`/login`, `/model`, `/profiles`, tarea. `SAMANTHA_CODING_AGENT_DIR`.

### Desarrollo

```bash
npm install --ignore-scripts
npm run check      # lint/format/tipos (no tests); corregir todo
./test.sh          # tests; nunca npm test ni vitest completo; sin keys reales/e2e
```

### Validación

`npm run check` limpio. `samantha-*.test.ts` **302 passed**; perfiles **11**; sistema/orquestador **28**. Sin commitear/pushear salvo pidas.

---

*Samantha builds on Pi. Fork license and notices retained. / Samantha se basa en Pi; se conservan licencia y avisos.*
