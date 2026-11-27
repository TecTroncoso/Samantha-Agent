/**
 * User hooks.
 *
 * A hook runs a shell command around the agent's work and can look at what happens. The command
 * receives the event as JSON on its standard input and answers with JSON on its standard output:
 *
 *   { "decision": "deny", "reason": "..." }        blocks the work
 *   { "decision": "ask", "reason": "..." }         sends the work to the user
 *   { "additionalContext": "..." }                 gives the model something to read
 *
 * A hook can only restrict the work: it never widens what the agent is allowed to do, and the
 * permission rules still decide every call it lets through.
 */

import type { ExtensionAPI, ExtensionContext, ToolCallEvent, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { type HookConfig, loadHookConfig } from "./config.ts";
import { type HookRun, runHook } from "./runner.ts";
import type { HookDefinition, HookEventName, HookInput } from "./types.ts";

/** The message type of the context a hook gives the model. */
const MESSAGE_TYPE = "samantha-hook-context";

/** Whether a hook applies to a tool call. */
function matchesTool(definition: HookDefinition, toolName: string): boolean {
	if (!definition.matcher || definition.matcher === "*") return true;
	return definition.matcher === toolName;
}

/** The reason shown when a hook denies a call. */
function deniedReason(definition: HookDefinition, run: HookRun): string {
	const reason = run.decision?.reason?.trim();
	return (
		`The ${definition.event} hook blocked this call: ${reason || "no reason given"}. ` +
		"Do not retry it. Tell the user what you wanted to do and ask them how to proceed."
	);
}

/** The reason shown when a hook needs the user and there is no UI to ask. */
function noUiReason(definition: HookDefinition, run: HookRun): string {
	const reason = run.decision?.reason?.trim();
	return (
		`The ${definition.event} hook needs the user's approval but there is no interactive UI to ask: ` +
		`${reason || "no reason given"}. Do not retry it. Tell the user what you wanted to run.`
	);
}

export default function hooksExtension(pi: ExtensionAPI): void {
	let config: HookConfig = { hooks: [], errors: [] };
	let loadedKey: string | undefined;
	let stopHookActive = false;
	/** The context of the last event, used by the events that arrive through the extension bus. */
	let lastCtx: ExtensionContext | undefined;

	/** Read the hooks of the project and of the agent directory. */
	function reload(ctx: ExtensionContext): void {
		config = loadHookConfig(ctx.cwd, getAgentDir(), ctx.isProjectTrusted());
		loadedKey = `${ctx.cwd}\u0000${ctx.isProjectTrusted()}`;
		for (const error of config.errors) ctx.ui.notify(error, "error");
	}

	/**
	 * Load the hooks the first time they are needed, so a session without a start event has
	 * them. The trust state is part of the key, because a project that becomes trusted during
	 * the session gets its own hooks.
	 */
	function ensureLoaded(ctx: ExtensionContext): void {
		if (loadedKey === `${ctx.cwd}\u0000${ctx.isProjectTrusted()}`) return;
		reload(ctx);
	}

	/** The hooks of one event, in the order they were configured. */
	function hooksFor(event: HookEventName, toolName?: string): HookDefinition[] {
		return config.hooks.filter(
			(definition) => definition.event === event && (toolName === undefined || matchesTool(definition, toolName)),
		);
	}

	/** The JSON every hook receives. */
	function hookInput(event: HookEventName, ctx: ExtensionContext, extra: Partial<HookInput> = {}): HookInput {
		return {
			session_id: ctx.sessionManager.getSessionId(),
			cwd: ctx.cwd,
			hook_event_name: event,
			...extra,
		};
	}

	/**
	 * Run the hooks of one event and collect what they decided.
	 *
	 * The first hook that denies or asks decides; the rest still run, because a hook can also
	 * leave context for the model.
	 */
	async function runHooks(
		event: HookEventName,
		ctx: ExtensionContext,
		extra: Partial<HookInput> = {},
		toolName?: string,
	): Promise<{ run?: HookRun; definition?: HookDefinition; contexts: string[] }> {
		const definitions = hooksFor(event, toolName);
		if (definitions.length === 0) return { contexts: [] };

		const input = hookInput(event, ctx, extra);
		let first: { run: HookRun; definition: HookDefinition } | undefined;
		const contexts: string[] = [];

		for (const definition of definitions) {
			const run = await runHook(definition, input, ctx.cwd);
			if (run.error) ctx.ui.notify(`The ${definition.event} hook failed: ${run.error}`, "warning");
			if (run.decision?.additionalContext) contexts.push(run.decision.additionalContext);
			const decision = run.decision?.decision;
			if (decision === "deny" || decision === "ask") {
				first ??= { run, definition };
			}
		}

		return first ? { run: first.run, definition: first.definition, contexts } : { contexts };
	}

	/** Give the model the context a hook left behind. */
	function deliverContext(contexts: string[]): void {
		if (contexts.length === 0) return;
		pi.sendMessage(
			{
				customType: MESSAGE_TYPE,
				content: contexts.join("\n\n"),
				display: true,
			},
			{ deliverAs: "steer" },
		);
	}

	pi.on("session_start", async (_event, ctx) => {
		ensureLoaded(ctx);
		lastCtx = ctx;
		const { contexts } = await runHooks("SessionStart", ctx);
		deliverContext(contexts);
	});

	pi.on("input", async (event, ctx) => {
		ensureLoaded(ctx);
		lastCtx = ctx;
		// A command or a template is not a request for the agent, so the hook does not see it.
		if (event.text.trimStart().startsWith("/")) return;

		const { run, contexts } = await runHooks("UserPromptSubmit", ctx, { prompt: event.text });
		if (run?.decision?.decision === "block") {
			ctx.ui.notify(
				`The UserPromptSubmit hook blocked the message: ${run.decision.reason || "no reason given"}`,
				"warning",
			);
			return { action: "handled" };
		}
		if (contexts.length > 0) {
			return { action: "transform", text: `${contexts.join("\n\n")}\n\n${event.text}` };
		}
		return undefined;
	});

	pi.on("tool_call", async (event: ToolCallEvent, ctx) => {
		ensureLoaded(ctx);
		lastCtx = ctx;
		const { run, definition, contexts } = await runHooks(
			"PreToolUse",
			ctx,
			{ tool_name: event.toolName, tool_input: event.input },
			event.toolName,
		);
		deliverContext(contexts);
		if (!run || !definition) return undefined;

		if (run.decision?.decision === "deny") {
			return { block: true, reason: deniedReason(definition, run) };
		}
		if (run.decision?.decision === "ask") {
			if (!ctx.hasUI) {
				return { block: true, reason: noUiReason(definition, run) };
			}
			const choice = await ctx.ui.select(`The ${definition.event} hook requires approval: ${event.toolName}`, [
				"Allow once",
				"Deny",
			]);
			if (choice === "Allow once") return undefined;
			return {
				block: true,
				reason: `The user denied this call: the ${definition.event} hook asked for approval. Do not retry it.`,
			};
		}
		return undefined;
	});

	pi.on("tool_result", async (event: ToolResultEvent, ctx) => {
		ensureLoaded(ctx);
		lastCtx = ctx;
		const input = { tool_name: event.toolName, tool_input: event.input, tool_response: event.content };
		const contexts: string[] = [];
		const after = await runHooks("PostToolUse", ctx, input, event.toolName);
		contexts.push(...after.contexts);
		// A subagent that ends and a task list that changes are events of their own, not only
		// another tool result.
		if (event.toolName === "subagent") {
			const stopped = await runHooks("SubagentStop", ctx, input);
			contexts.push(...stopped.contexts);
		}
		if (event.toolName === "todo") {
			const created = await runHooks("TaskCreated", ctx, input);
			contexts.push(...created.contexts);
		}
		if (contexts.length === 0) return undefined;
		return {
			content: [...event.content, ...contexts.map((text) => ({ type: "text" as const, text }))],
		};
	});

	pi.on("session_before_compact", async (event, ctx) => {
		ensureLoaded(ctx);
		lastCtx = ctx;
		const { run, contexts } = await runHooks("PreCompact", ctx, {
			reason: event.reason,
			will_retry: event.willRetry,
		});
		// The hook cannot change the prompt of the compaction, so what it says reaches the model
		// right after it.
		deliverContext(contexts);
		if (run?.decision?.decision === "deny" || run?.decision?.decision === "block") {
			ctx.ui.notify(
				`The PreCompact hook cancelled the compaction: ${run.decision.reason || "no reason given"}`,
				"warning",
			);
			return { cancel: true };
		}
		return undefined;
	});

	pi.on("session_shutdown", async (event, ctx) => {
		ensureLoaded(ctx);
		// The session is going away, so a hook runs for its side effects, not for the model.
		await runHooks("SessionEnd", ctx, { reason: event.reason });
	});

	pi.on("agent_before_settle", async (_event, ctx) => {
		ensureLoaded(ctx);
		const { run, contexts } = await runHooks("Stop", ctx, { stop_hook_active: stopHookActive });
		deliverContext(contexts);
		if (run?.decision?.decision !== "block") {
			stopHookActive = false;
			return undefined;
		}
		// A hook that keeps every turn alive would loop forever, so the second block is ignored.
		if (stopHookActive) {
			ctx.ui.notify("The Stop hook kept the turn alive twice; the turn ends here.", "warning");
			stopHookActive = false;
			return undefined;
		}
		stopHookActive = true;
		return { continue: true };
	});

	// The events that other extensions publish on the bus. The context of the last event of the
	// session answers for them, because they arrive without a context of their own.
	pi.events.on("samantha:notification", async (data) => {
		const ctx = lastCtx;
		if (!ctx) return;
		ensureLoaded(ctx);
		const { message } = data as { message?: string };
		const { contexts } = await runHooks("Notification", ctx, { message });
		deliverContext(contexts);
	});

	pi.events.on("samantha:instructions_loaded", async (data) => {
		const ctx = lastCtx;
		if (!ctx) return;
		ensureLoaded(ctx);
		const { files } = data as { files?: string[] };
		const { contexts } = await runHooks("InstructionsLoaded", ctx, { files });
		deliverContext(contexts);
	});

	pi.registerCommand("hooks", {
		description: "Show the configured hooks and the problems found while loading them",
		handler: async (_args, ctx) => {
			reload(ctx);
			if (config.hooks.length === 0) {
				ctx.ui.notify("No hooks are configured. Put them in hooks.json next to permissions.json.", "info");
				return;
			}
			const lines = config.hooks.map((hook) => {
				const matcher = hook.matcher ?? "*";
				const timeout = hook.timeoutSeconds ? `, ${hook.timeoutSeconds}s` : "";
				return `${hook.event} [${matcher}]${timeout}: ${hook.command} [${hook.origin}]`;
			});
			ctx.ui.notify([`Hooks: ${config.hooks.length}`, ...lines].join("\n"), "info");
			for (const error of config.errors) ctx.ui.notify(error, "error");
		},
	});
}
