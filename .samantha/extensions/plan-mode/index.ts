/**
 * Plan mode.
 *
 * A read-only planning phase followed by an approved execution phase:
 *
 *   /plan-mode    enter or leave planning mode
 *   /plan-execute execute the plan produced during the planning phase
 *
 * Unlike the Pi example extension, this one keeps a single task list: execution
 * tracking uses the `todo` tool, so the plan and the work stay in one place.
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Mode = "off" | "planning" | "executing";

interface PlanModeState {
	mode: Mode;
	plan?: string;
	toolsBeforePlanMode?: string[];
}

const PLAN_ENTRY_TYPE = "samantha-plan-mode";

/** Tools that stay active while planning. Everything that can change files is dropped. */
const PLANNING_TOOLS = ["read", "grep", "find", "ls", "bash", "subagent", "todo"];

/** Subagents that cannot modify the project, so they are safe during planning. */
const READ_ONLY_SUBAGENTS = new Set(["plan", "explore"]);

/** Read-only shell commands allowed while planning. */
const SAFE_COMMAND_PATTERNS = [
	/^\s*git\s+(status|log|diff|show|branch|remote|blame|describe|ls-files)/i,
	/^\s*(ls|pwd|cat|head|tail|wc|stat|file|du|df|tree|realpath)\b/,
	/^\s*(grep|rg|fd|find|ag)\b/,
	/^\s*(node|python|python3|npm|pnpm|yarn)\s+(--version|-v|list|ls|view|info|outdated)\b/i,
	/^\s*(echo|printf|date|whoami|uname|env|printenv)\b/,
];

/** Shell syntax that can smuggle a second command past the allowlist. */
const COMMAND_CHAINING = /(\|\||&&|;|\||`|\$\()/;

const PLAN_SECTION = `# Plan mode

You are in planning mode. This phase is read-only: do not create, edit, or delete files.

- Use read, grep, find, and ls to understand the code. Use bash only for read-only commands such as git status, git log, and git diff.
- Use the subagent tool only with the read-only "plan" and "explore" agents.
- Use the todo tool to track the investigation steps, not the implementation.

When you have enough context, answer with the plan under a "Plan:" header, as a numbered list of concrete steps. Each step names the files to change and what to change in them. End with the files that matter most:

### Critical Files for Implementation
- path/to/file

Do not start implementing. The user reviews the plan before anything is written.`;

function isSafePlanningCommand(command: string): boolean {
	if (COMMAND_CHAINING.test(command)) return false;
	return SAFE_COMMAND_PATTERNS.some((pattern) => pattern.test(command));
}

function isAssistantMessage(message: unknown): message is AssistantMessage {
	return (
		typeof message === "object" &&
		message !== null &&
		(message as AssistantMessage).role === "assistant" &&
		Array.isArray((message as AssistantMessage).content)
	);
}

/** Text of an assistant message, including thinking blocks where models put the plan. */
function assistantText(message: AssistantMessage): string {
	return message.content
		.map((block) => {
			if (block.type === "text") return block.text;
			if (block.type === "thinking") return block.thinking ?? "";
			return "";
		})
		.join("\n");
}

/** The plan is the text under the last "Plan:" header, or the whole message when there is none. */
function extractPlan(text: string): string {
	const match = /(^|\n)\s*plan\s*:?\s*\n/i.exec(text);
	if (!match || match.index === undefined) return text.trim();
	return text.slice(match.index + match[0].length).trim();
}

export default function planModeExtension(pi: ExtensionAPI): void {
	let mode: Mode = "off";
	let plan: string | undefined;
	let toolsBeforePlanMode: string[] | undefined;

	pi.registerFlag("plan", {
		description: "Start in plan mode (read-only exploration)",
		type: "boolean",
		default: false,
	});

	function persist(): void {
		pi.appendEntry<PlanModeState>(PLAN_ENTRY_TYPE, { mode, plan, toolsBeforePlanMode });
	}

	function updateStatus(ctx: ExtensionContext): void {
		if (mode === "planning") {
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("warning", "plan mode (read-only)"));
		} else if (mode === "executing") {
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("accent", "executing plan"));
		} else {
			ctx.ui.setStatus("plan-mode", undefined);
		}
	}

	function enterPlanningMode(ctx: ExtensionContext): void {
		if (toolsBeforePlanMode === undefined) toolsBeforePlanMode = pi.getActiveTools();
		const available = new Set(pi.getActiveTools());
		pi.setActiveTools(PLANNING_TOOLS.filter((name) => available.has(name)));
		mode = "planning";
		updateStatus(ctx);
		persist();
	}

	function leavePlanningMode(ctx: ExtensionContext): void {
		if (toolsBeforePlanMode) pi.setActiveTools(toolsBeforePlanMode);
		toolsBeforePlanMode = undefined;
		mode = "off";
		updateStatus(ctx);
		persist();
	}

	pi.registerCommand("plan-mode", {
		description: "Toggle plan mode (read-only exploration)",
		handler: async (_args, ctx) => {
			if (mode === "planning") {
				leavePlanningMode(ctx);
				ctx.ui.notify("Plan mode off. Tools are back to normal.", "info");
				return;
			}
			if (mode === "executing") {
				ctx.ui.notify("A plan is being executed. Use the todo tool to track the steps.", "info");
				return;
			}
			enterPlanningMode(ctx);
			ctx.ui.notify("Plan mode on: read-only. Research the code and write the plan.", "info");
		},
	});

	pi.registerCommand("plan-execute", {
		description: "Execute the plan produced in plan mode",
		handler: async (_args, ctx) => {
			if (mode === "executing") {
				ctx.ui.notify("The plan is already being executed.", "info");
				return;
			}
			if (!plan) {
				ctx.ui.notify("No plan yet. Run /plan-mode and ask for a plan first.", "warning");
				return;
			}
			startExecution(ctx, plan);
		},
	});

	function startExecution(ctx: ExtensionContext, planText: string): void {
		if (toolsBeforePlanMode) pi.setActiveTools(toolsBeforePlanMode);
		toolsBeforePlanMode = undefined;
		mode = "executing";
		plan = undefined;
		updateStatus(ctx);
		persist();
		pi.sendUserMessage(
			`Execute this plan.\n\n${planText}\n\nUse the todo tool to track the steps: create one todo per step, mark it in_progress before starting, and completed as soon as it is done and verified.`,
		);
	}

	pi.on("before_agent_start", async (event, ctx) => {
		if (mode === "planning") {
			event.systemPromptOptions.sections.plan_mode = PLAN_SECTION;
		}
		updateStatus(ctx);
	});

	// Planning is read-only: block the tools that can change the project.
	pi.on("tool_call", async (event) => {
		if (mode !== "planning") return;
		if (event.toolName === "edit" || event.toolName === "write" || event.toolName === "powershell") {
			return {
				block: true,
				reason: `Plan mode is read-only, so ${event.toolName} is disabled. Run /plan-mode to leave plan mode before changing files.`,
			};
		}
		if (event.toolName === "bash") {
			const command = String((event.input as { command?: unknown }).command ?? "");
			if (!isSafePlanningCommand(command)) {
				return {
					block: true,
					reason: `Plan mode only allows read-only commands. Blocked: ${command}`,
				};
			}
			return;
		}
		if (event.toolName === "subagent") {
			const input = event.input as { agent?: unknown; tasks?: { agent?: unknown }[]; chain?: { agent?: unknown }[] };
			const names = [
				input.agent,
				...(input.tasks ?? []).map((task) => task.agent),
				...(input.chain ?? []).map((step) => step.agent),
			];
			const blocked = names.some((name) => typeof name !== "string" || !READ_ONLY_SUBAGENTS.has(name));
			if (blocked) {
				return {
					block: true,
					reason: `Plan mode only allows the read-only subagents: ${[...READ_ONLY_SUBAGENTS].join(", ")}.`,
				};
			}
		}
	});

	pi.on("agent_end", async (event, ctx) => {
		if (mode !== "planning") return;
		const lastAssistant = [...event.messages].reverse().find(isAssistantMessage);
		if (!lastAssistant) return;
		const extracted = extractPlan(assistantText(lastAssistant));
		if (!extracted) return;
		plan = extracted;
		persist();

		if (!ctx.hasUI) return;
		const choice = await ctx.ui.select("Plan ready. What next?", [
			"Execute the plan",
			"Keep planning",
			"Discard the plan",
		]);
		if (choice === "Execute the plan") {
			startExecution(ctx, extracted);
		} else if (choice === "Discard the plan") {
			plan = undefined;
			persist();
		}
	});

	pi.on("session_start", async (_event, ctx) => {
		if (pi.getFlag("plan") === true) {
			mode = "planning";
			toolsBeforePlanMode = pi.getActiveTools();
			pi.setActiveTools(PLANNING_TOOLS.filter((name) => new Set(toolsBeforePlanMode).has(name)));
		}

		const entries = ctx.sessionManager.getEntries();
		const entry = entries
			.filter(
				(candidate: { type: string; customType?: string }) =>
					candidate.type === "custom" && candidate.customType === PLAN_ENTRY_TYPE,
			)
			.pop() as { data?: PlanModeState } | undefined;
		if (entry?.data) {
			mode = entry.data.mode ?? mode;
			plan = entry.data.plan ?? plan;
			toolsBeforePlanMode = entry.data.toolsBeforePlanMode ?? toolsBeforePlanMode;
		}

		if (mode === "planning" && toolsBeforePlanMode) {
			pi.setActiveTools(PLANNING_TOOLS.filter((name) => new Set(toolsBeforePlanMode).has(name)));
		}
		updateStatus(ctx);
	});
}
