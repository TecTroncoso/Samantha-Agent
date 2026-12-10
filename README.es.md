# Samantha

**Samantha** es un harness de agente de código: una CLI interactiva que lee, edita y ejecuta código contigo. Es un fork de [Pi](https://github.com/earendil-works/pi) que mantiene el núcleo Pi casi intacto y añade una capa de **extensiones** propia en `.samantha/extensions/`, más una **configuración portable** que viaja con el proyecto. La mayoría no toca el núcleo; la merge con upstream sigue fácil.

**Idioma**: [English](README.md) · [Español](README.es.md)

---

## Qué es

- **Harness de agente de código** sobre Pi (`packages/coding-agent`, `packages/ai`, `packages/tui`, …). `Samantha.cmd` lo ejecuta desde este checkout en Windows; `pi-test.bat` es el launcher. `SAMANTHA_CODING_AGENT_DIR` reubica la configuración.
- **Configuración portable**: todo vive en `.samantha/`. Settings, extensiones, subagentes, skills, prompts, assets de orquestación, hooks, permisos, referencias, perfiles de modelo y system prompt viajan con el repo. Runtime (credenciales `auth.json`, `models.json`, `models-store.json`, `trust.json`, sesiones, checkpoints, memoria, logs, worktrees, …) ignorado por git. Ver [`.samantha/README.md`](.samantha/README.md).
- **Extensiones, no parches al núcleo**: `.samantha/extensions/*/index.ts`. `Samantha.cmd` carga una copia portable `--no-extensions --extension <.samantha>` + builtins `llama.cpp`, `codemode`, `tool-search`, `mcp`, para no registrar dos veces.

## Herramientas de código

- `read`, `edit`, `write`, `grep`, `find`, `ls`, `bash`, `powershell`.
- **`patch`** multiarchivo (add/update/move/delete).
- **Format on write** (`.samantha/formatters.json`); **`npm run check`** lint+format+tipos (no tests); tests `./test.sh`, nunca `npm test`.
- **Tool output** spilling, sugerencias de ruta, **nested instructions**, **@path** seguro, **LSP**, **web-fetch**, **web-search**, **codemode**, **MCP**, **llama.cpp**.
- **Chrome DevTools MCP** (`.samantha/extensions/chrome-devtools.ts`): registra `chrome-devtools`, ejecuta `npx -y chrome-devtools-mcp@1.15.0 --no-usage-statistics`. Detecta Google Chrome, Chrome for Testing, Chromium, Edge, Brave, Vivaldi, Opera, Arc (familia Chromium) en Windows/macOS/Linux; pasa `--executablePath`. Soporte oficial upstream: Google Chrome + Chrome for Testing; otros navegadores Chromium pueden funcionar. **Firefox/Safari no soportados.** Overrides: `SAMANTHA_BROWSER_PATH`, `SAMANTHA_BROWSER_URL`, `SAMANTHA_WS_ENDPOINT`. Sin navegador compatible ni override, solo falla esta extensión con instrucciones.
- **Git**, **worktrees**, **background tasks**, **rewind/checkpoints**, **memoria**, **todo**, **question**, **statusline**, **notificaciones**, **estilos de salida**, **`skill`**, **plan/plan-execute**, **format**.

## Permisos y seguridad

- `allow`/`deny`/`ask` por tool/patrón en `.samantha/permissions.json`.
- Reglas **locked** que ningún `allow` amplio esconde; **shadowing**; **directorios externos** + concesiones por sesión; hooks solo pueden restringir, no ampliar; hooks de proyecto solo en proyecto confiable.
- Sin `any`, sin imports inline, artefactos en inglés por defecto, sin secretos commiteados, sin git destructivo.

## Hooks

`.samantha/hooks.json`, shell, JSON por stdin. Eventos: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, `PreCompact`, `SessionEnd`, `SubagentStop`, `TaskCreated`, `InstructionsLoaded`, `Notification`. `/hooks`.

## Subagentes

- Proceso Samantha separado, contexto propio. `.samantha/agents/<name>.md`: `name`, `description`, `tools`, `model`, `thinking`.
- Tool `subagent`: single, `tasks`, `chain`, `agent`, `task`, `cwd`, `agentScope`, `background`, `confirmProjectAgents`. `subagent_output`, `subagent_stop`, `subagent_steer`, `subagent_reply`.
- **Background** + cola de finalización; mensajería hijo↔padre `notify_parent`, `query_parent`, `subagent_reply`, `subagent_steer`; `SAMANTHA_PARENT_IPC`; hijo `SAMANTHA_SUBAGENT=1`.
- Disciplina de delegación de Gentle Shell; `.samantha/assets/orchestrator-*.md`.
- **14 agentes**: `explore`, `general-purpose`, `plan`, `verification` + adaptados de Gentle Shell `gentle-ai-explore`, `gentle-ai-verify`, `gentle-ai-worker`, `jd-judge-a`, `jd-judge-b`, `jd-fix-agent`, `review-risk`, `review-readability`, `review-reliability`, `review-resilience`.
- **No copiados verbatim**: adaptados; sin `RDD`, `ODD`, `mem_*`, `codegraph`, `gentle_review`, `gentle_review_scope`, `subagent_*`, `graph-v1`, `compact-v2`, `review-refuter`/`review-validator` in-process, `sdd-*` sin fuente `.md`.

## `/goal`

Seguir trabajando hasta cumplir objetivo, adaptado de OpenCode `GoalPlugin`, Claude Code `Stop` + tasks, Gentle Shell `orchestrator`/`verification`.

- `/goal <objetivo> | pause | resume | clear | organic | full-delegation`; sin args `status`; objetivo user data `<untrusted_objective>`.
- `.samantha/extensions/goal`. `agent_before_settle` Stop-style; `agent_settled`.
- Reviewer no-tooling `ctx.modelRegistry.complete`, `reasoning:off`, `toolChoice:none`, verdict `done|continue|blocked|paused|wait`, `reason`, `next_step`. No claim del assistant.
- `kickoff`, `continuation`, `context` reminder. `MAX_OBJECTIVE 4000`, `MAX_ROUNDS 50`, `MAX_STALLS 3`. `sameReason`, `usedTools`, `replaceGoal`. `pause`/`resume`. `wait`.
- `.samantha/goals/<session>.json`, `boot`, `goals/` ignorado. `WAIT_LIMIT 30m`, `wait`, `watch`/`touch`, `agent_start`, `message_*`, `agent_settled`, `session_compact`, `session_shutdown`. `isContextOverflow` retry + `compaction`, `firstKeptEntryId`, `compacted`. `orchestratorMode organic|full-delegation` local + `<goal_orchestrator_mode>`, `full-delegation` simplificado, no `profiles.json`, no Claude `Task*`, RDD/ODD.

## Perfiles de modelo (`profiles.json` + `/profiles`)

Poner el modelo de IA que lista `/model` **y su nivel de thinking para el `orchestrator` y para cada agente**.

- Archivo **`.samantha/profiles.json`** (no `profile.js`), leído/escrito por `profiles`. **No** se lee `gentle-pi`; formato compatible.
- Asignación `{ "model": "provider/model" | "inherit", "thinking": "off|minimal|low|medium|high|xhigh|max" }`, cualquiera opcional.
- Roles: **`orchestrator`** reservado + nombre de agente. No es subagente; `orchestrator.model: "inherit"` no cambia el modelo; `inherit` agente = padre.
- Precedencia perfil > frontmatter agente > padre. `orchestrator` `model` luego `thinking` (recortado). Rol desconocido o valor inválido se ignora; `provider/model` o id inequívoco; registro `/model`.
- **Formatos**: `gentle-pi.agent_model_profile`; `gentle-pi.agent_model_profiles` con `active`; `{ "profiles": {...}, "active": "..." }`.
- **Aplicado automáticamente** en `session_start`. **No `/profile`.** `/profiles` (plural) = menú para **editar**. `/profiles` → perfil → por rol modelo + thinking → **Save and apply**/`Cancel`. Escribe `profiles.json`, `active`, reaplica `orchestrator`; subagentes leen al lanzarse; Cancel no escribe.
- **CLI `--model` explícito gana** al iniciar; hijo `SAMANTHA_SUBAGENT=1` ignora `orchestrator`; el `--model` que pasa `subagent` es la elección del padre. Editar a mano también.
- `/profile` no existe. `/profiles` lee `.samantha/profiles.json`. Gentle Shell `/gentle:profiles`, no `/profile`.

## Prompt de orquestador

- `.samantha/system-prompt.md`; extensión `system-prompt`.
- Sección **`<orchestrator>`**, versión concisa de Gentle Shell `orchestrator.md`: small/large + *resume test*, riesgo alto, *no infla contexto del padre*, `## Allowed edit surfaces`, disparadores (Ask, Evidence-budget, Verification, Track, Writer, Incident, Context backstop), `subagent*`, `todo`, `background_task`, `worktree`, `orchestrator-*.md`, `profiles.json`, `orchestrator`, sin commits salvo pidas, superficies disjuntas/worktrees, control humano.
- `<persona>` **arquitecto senior siempre activo** + `<language_and_artifacts>`, `<response_discipline>`, `<skill_loading>`, `<system>`, `<doing_tasks>`, `<following_conventions>`, `<executing_actions>`, `<proactiveness>`, `<using_your_tools>`, `<tone_and_style>`, `<output_efficiency>`, `<docs>`; `{tool_hints}`.
- Subagentes no están en `system-prompt.md`; son `.samantha/agents/*.md`. `sections.subagents` lista agentes + modelo efectivo.

## Proveedores, modelos y endpoints OpenAI-compatible

- **OpenAI Compatible** en **`/login`** con API key (no `/openai-compatible`): alias, endpoint `http(s)`, API key; `createProvider` + `auth.apiKey.login`; `GET <endpoint>/models`; `GET <endpoint>/models?client_version=cpa`; **todos los modelos descubiertos activados**; `.samantha/models.json`; `enabledModels`; sobrevive reinicios; `/model`, `/profiles`. API key local, no commiteada. Sin clave nvidia.
- **Thinking + ventana se toman en OpenAI Compatible** sin tocar otros proveedores. `reasoning` ya no `false` hardcoded: `reasoning`, `supports_reasoning`, `supports_thinking`, `supportsReasoning`; default permisivo; `thinkingLevelMap`; `compat.supportsReasoningEffort`, `thinkingFormat`, `maxTokensField`, `requiresReasoningContentOnAssistantMessages`, `supportsThinkingTokenBudget`, `thinkingTokenBudgetField`; `compat.supportsReasoningEffort:false`. CLIProxyAPI `GET <endpoint>/models?client_version=cpa`, `max_context_window`, `max_context_window_tokens`, `max_context_length`, `max-context-length`, `max_tokens`, `supported_reasoning_levels`, `default_reasoning_level`, `thinking`. `none` → `off`, `xhigh`, `max`, `ultra` → `max`, etc.; `thinkingFormat:"openai"`, `compat.supportsReasoningEffort`. `/thinking`, `/profiles`, subagentes. Razonamiento `reasoning`, `reasoning_content`, `reasoning_text`, `reasoning_details`, … si el endpoint lo devuelve.
- **Ventana de contexto**: `contextWindow`, `context_window`, `contextLength`, `context_length`, `max_model_len`, `max_context_length`, `max_context_window`, `max_context_window_tokens`, `max_context_tokens`, `context_window_tokens`, `max-context-length`, `maxContextLength`, `maxContextWindow`, …; `maxTokens`, `maxOutputTokens`, `max_output_tokens`, `max_completion_tokens`, `max_tokens`, …; `input`/`input_modalities`. **Por cada modelo**, no uno global. Fallback `contextWindow:128000`, `maxTokens:8192`, `input:["text"]`. Corregir en `models.json`. Lo desconocido no se inventa. Los cambios en `packages/ai` se limitan a puertos Pi 1.6.0, catálogo generado y modelos `gpt-6.2-*`. Detalle: [`.samantha/README.md`](.samantha/README.md).

## Render del thinking

- **`/thinking` sin cambios** (`off|minimal|low|medium|high|xhigh|max`; no show/hide).
- Estilo OpenCode en `assistant-message.ts`: `+` colapsado / `-` expandido; clic; `Thinking` streaming, `Thought` final; `reasoningSummary` `**título**`; `reasoningContent` quita `[REDACTED]`; `thinkingText`; body italic. `hideThinkingBlock`, `hiddenThinkingLabel`. No cambia comando `/thinking`, no `SplitBorder`, no duración.

## Skills

**16 skills** `.samantha/skills/`, incl. `skillify`, `security-review`, `security-audit`, `update-config`, `debug`, `comment-writer`, `work-unit-commits`, `cognitive-doc-design`, `issue-creation`, `branch-pr`, `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use`, `reverse-any-video`, `style-sampling`. `skill`. `skill_loading`.

## Comandos principales

| Comando | Qué hace |
|---|---|
| `/login` | Conectar proveedor, incl. **OpenAI Compatible** |
| `/model` | Elegir modelo |
| `/profiles` | Modelo + thinking de `orchestrator` y cada agente; escribir `profiles.json` |
| `/thinking` | Fijar nivel de thinking |
| `/goal` | Seguir trabajando hasta cumplir objetivo `[pause|resume|clear|organic|full-delegation]` |
| `/permissions` | Ver/recargar permisos |
| `/hooks` | Ver/recargar hooks |
| `/subagents` | Listar subagentes de la sesión |
| `/notifications` | Configurar notificaciones |
| `/style` | Elegir estilo de salida |
| `/references` | Ver/recargar referencias externas |
| `/rewind` | Restaurar archivos a checkpoint anterior |

Tools añadidas: `subagent`, `subagent_output`, `subagent_stop`, `subagent_reply`, `subagent_steer`, `todo`, `question`, `web_fetch`, `web_search`, `worktree`, `lsp`, `skill`, `background_task`, `task_output`, `task_stop`, `patch`.

## Configuración portable

```
.samantha/
  settings.json          tools/settings
  permissions.json       permisos (opcional)
  hooks.json             hooks (opcional)
  references.json        referencias externas (opcional)
  profiles.json          modelo + thinking por rol (opcional)   [NO profile.js]
  system-prompt.md       secciones (+ <orchestrator>)
  extensions/            capa de extensiones (+ profiles, openai-compatible, goal)
  agents/                14 definiciones
  skills/                16 skills
  prompts/               /init, /simplify, /remember, /verify, /review, /plan
  assets/                orchestrator-delegation.md, orchestrator-writer.md, orchestrator-verification.md
```

Runtime ignorado por git. Referencia completa: [`.samantha/README.md`](.samantha/README.md).

## Ejecutar

```bat
Samantha.cmd
```

```bash
npm install --ignore-scripts
```

`/login`, `/model`, `/profiles`, tarea. `SAMANTHA_CODING_AGENT_DIR`.

**Instalación global Windows**: ejecuta `InstallSamantha.cmd`, `1) Install global`, nueva terminal, `Samantha`. `npm install --ignore-scripts`, `npm run build`, shim `%LOCALAPPDATA%\Samantha\bin\Samantha.cmd`, USER `PATH`. `2) Uninstall / remove`: quita shim + `PATH`, no source, `.samantha`, credenciales, sesiones, perfiles, `SAMANTHA_CODING_AGENT_DIR`. No npm `samantha`.

**Instalación global Linux**: ejecuta `./InstallSamantha.sh`, `1) Install global`, nueva terminal, `Samantha`. `npm install --ignore-scripts`, `npm run build`, `Samantha.sh`, shim `Samantha` en `${XDG_DATA_HOME:-$HOME/.local/share}/Samantha/bin`, `PATH` en `~/.profile`. Overrides `SAMANTHA_INSTALL_ROOT`, `SAMANTHA_GLOBAL_BIN_DIR`, `SAMANTHA_PROFILE`. `2) Uninstall / remove`: quita shim + `PATH`, no source, `.samantha`, credenciales, sesiones, perfiles, `SAMANTHA_CODING_AGENT_DIR`. No npm `samantha`.

## Samantha vs bases Pi, y Pi 1.5.2 → 1.6.0

- **No version bump**: Samantha sigue `@earendil-works/pi-coding-agent` `1.5.2`; Pi 1.6.0 se merge/puerto sin renombrar Samantha `1.5.2` como `1.6.0`.
- **Samantha 1.5.2 vs Pi 1.5.2 limpio**: `pi-1.5.2-base` (`v1.5.2`, `b4afdddf4`, `.pi`, sin Samantha). Samantha `@earendil-works/pi-coding-agent` `1.5.2` + `.samantha`. `piConfig.name Samantha`, `.samantha`, `Samantha`, `SAMANTHA_*`, `Samantha.cmd`, `InstallSamantha.cmd`.
- **Cambios Samantha**: `packages/*`; `patch`, `path-suggestions`, `tool-output`, `orchestrator`, `profiles`, `goal`, `orchestratorMode`, `openai-compatible`, `verification`, `subagent`, `hooks`, `permissions`, `thinking`, `todo`, `notifications`, `styles`, `references`, `rewind`, `worktree`, `memory`, `lsp`, `format-on-write`, `background-task`, `question`, `provider`, `OpenAI Compatible`. `.samantha` no se copia sobre upstream. Hooks incluyen `SubagentStop`.
- **Fuente Pi 1.6.0**: `pi-main`, `pi-1.5.2-base`. Pi 1.6.0 no es base limpia sin Samantha; preservar `.samantha`, `/goal`, `/profiles`, `orchestrator`, `SAMANTHA_*`, `Samantha`, `.samantha/profiles.json`, `.samantha/goals`, `profiles.json`, `models.json`.
- **Mejoras Pi 1.6.0 traídas a Samantha**:
  - `render()` devuelve `readonly string[]`; `Container` cachea `ChildLines`; copiar antes de modificar líneas renderizadas.
  - Componentes render actualizados/chequeados (`assistant-message`, `bash-execution`, `model-selector`, `oauth-selector`, `scoped-models-selector`, `scroll-view`, `scroll`, `fullscreen`, `render`) donde existen; extensiones `.samantha` se typecheckean.
  - `find`/`grep`: patrones relativos al directorio de búsqueda, `./src/*.ts`, `**/src/*.ts`, no escapar sobre `path`; conservar `ToolOutputSpill`, `fullOutputPath`, `truncate`, `output`.
  - Hooks sesión/agente: `session_start`, `session_shutdown`, `agent_before_settle`, `agent_settled`, `session_compact`, `session_compact_failed`, `session_tree`, `context`, `compaction`, `aborted`, `withSession`, `ctx.sessionManager`. No `session`, `session.deleted`, `SessionIdleBackground`, `ctx.session`, `ctx.event`, `stop_hook_active`, `SubagentStop` en Pi-main.
  - MCP/tool search: `tool_search`, `mcp_servers`, `subagent_*`. No `mem_*`, `ScheduleCronTool`.
  - `@earendil-works/pi-coding-agent` `undici` `8.12.4`.
  - `gpt-6.2-astra` y `gpt-6.2-sol` en `openai-codex`; `OPENAI_STANDARD_COSTS`, `OPENAI_TOOL_SEARCH_MODEL_IDS`; no `nan`. Samantha `Qwen`, `llama.cpp`, `orchestrator`, `thinking`, `/thinking`, `/goal`, `/profiles`.
- **1.5.2 → 1.6.0**: merge 3-way `pi-1.5.2-base` + Samantha + `pi-main`; no version bump. `.samantha`. `npm run check`, `samantha-*`, smoke. no `git checkout .`, `git clean`, `git reset`, `git stash`, `git add -A`, `--no-verify`, no force. `npm install --ignore-scripts`.

## Desarrollo

```bash
npm install --ignore-scripts
npm run check      # lint/format/tipos (no tests); corregir todo
./test.sh          # tests; nunca npm test ni vitest completo; sin keys reales/e2e
```

## Validación

`npm run check` limpio. `samantha-*.test.ts` **306 passed**; `samantha-goal` **3**; `samantha-openai-compatible` **7**; perfiles **11**; `assistant-message` **15**; sistema/orquestador **28**. No `npm test`. Commiteado/pusheado cuando se pide.

---

*Samantha se basa en Pi. Se conservan licencia y avisos.*
