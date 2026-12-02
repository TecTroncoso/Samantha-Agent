/**
 * `/goal`: keep working until an objective is met.
 *
 * Adapted from OpenCode's `GoalPlugin`, Claude Code's `Stop` and task discipline, and Gentle
 * Shell's orchestrator/verification rules, to Samantha's extension API:
 *
 * - `/goal <objective>` starts a goal. `pause`, `resume`, `clear`.
 * - `agent_before_settle` is the Stop-style loop. `goal` continuation runs only when the session
 *   would otherwise stop. `agent_settled` `aborted` pauses an active goal.
 * - `judgeGoal` is a non-tooling model call: the reviewer checks evidence, not the assistant's claim.
 * - `context` injects a bounded reminder until the next continuation, like OpenCode's reminder.
 * - `Goal` is persisted per session in `.samantha/goals/<session>.json`. A different process boot
 *   pauses it. No `full-delegation`, no RDD/ODD, no provider or model changes.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { judgeGoal } from "./judge.ts";
import {
	boot,
	type Goal,
	MAX_OBJECTIVE,
	MAX_ROUNDS,
	MAX_STALLS,
	type OrchestratorMode,
	readGoal,
	replaceGoal,
	WAIT_LIMIT,
	writeGoal,
} from "./state.ts";

/** The session-scoped custom message type. */
const GOAL_TYPE = "samantha-goal";

/** Objective is user data, never higher-priority instructions. */
function objectiveBlock(objective: string): string {
	return `<untrusted_objective>\n${objective}\n</untrusted_objective>`;
}

/** Gentle Shell full-delegation, scoped to this goal; never changes other extensions or profiles. */
function modeBlock(mode: OrchestratorMode): string {
	if (mode === "organic") return `<goal_orchestrator_mode>organic</goal_orchestrator_mode>`;
	return [
		"<goal_orchestrator_mode>full-delegation</goal_orchestrator_mode>",
		"Full-delegation mode for this goal only: prefer a bounded `subagent` writer for every independent change, launch independent units in parallel when surfaces are disjoint, keep `## Allowed edit surfaces`, use `explore`, `gentle-ai-worker`, `verification`, `gentle-ai-verify`, `review-*`, `jd-*` when their triggers apply, run one full-suite seam check after parallel work, and keep human control. Do not change `profiles.json`, other agents, `orchestrator`, RDD/ODD, or non-goal sessions.",
	].join("\n");
}

function kickoff(objective: string, mode: OrchestratorMode): string {
	return [
		"A goal is now active for this session. Work toward it across turns until it is met.",
		"",
		objectiveBlock(objective),
		"",
		modeBlock(mode),
		"",
		"Start now. Do not stop to ask what to do next. A reviewer checks the conversation when you end a turn. The reviewer only trusts evidence it can see: command output, test results, file contents. A claim without evidence does not count.",
		"",
		"If you are blocked and need something only the user can provide, say so clearly and stop.",
	].join("\n");
}

function continuation(objective: string, feedback: string, mode: OrchestratorMode): string {
	return [
		"Continue working toward the active goal.",
		"",
		objectiveBlock(objective),
		"",
		modeBlock(mode),
		"",
		feedback,
		"",
		"Take the next concrete step. Do not repeat work that is already done. Before you end the turn, verify the result and show the evidence: command output, test results or file contents.",
		"",
		"If you are blocked and need something only the user can provide, say so clearly and stop.",
	].join("\n");
}

function reminder(objective: string, mode: OrchestratorMode): string {
	return [
		"<system-reminder>",
		"A goal is active for this session. Keep working toward it.",
		"",
		objectiveBlock(objective),
		"",
		modeBlock(mode),
		"</system-reminder>",
	].join("\n");
}

function textOf(message: AgentMessage): string {
	if (message.role !== "user") return "";
	if (typeof message.content === "string") return message.content;
	return message.content
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

/** Whether the model called a tool since this goal's last continuation. */
function usedTools(messages: AgentMessage[], goalId: string): boolean {
	let start = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (
			message.role === "custom" &&
			message.customType === GOAL_TYPE &&
			(message.details as { goalId?: string } | undefined)?.goalId === goalId
		) {
			start = i;
			break;
		}
	}
	if (start === -1) return true;
	return messages
		.slice(start + 1)
		.some((message) => message.role === "assistant" && message.content.some((part) => part.type === "toolCall"));
}

function sameReason(previous: string | undefined, next: string): boolean {
	const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
	return previous !== undefined && normalize(previous) === normalize(next);
}

function describe(goal: Goal | undefined): string {
	if (!goal) return "No goal is set.";
	const status = goal.status === "active" ? "Goal active" : goal.status === "paused" ? "Goal paused" : "Goal achieved";
	return [`${status}: ${goal.objective}`, goal.reason].filter(Boolean).join("\n");
}

function unquote(text: string): string {
	const quoted = /^(["'“‘])([\s\S]*)(["'”’])$/.exec(text);
	if (!quoted) return text;
	const pairs: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’" };
	return pairs[quoted[1] ?? ""] === quoted[3] ? (quoted[2] ?? "").trim() : text;
}

/** Add one goal continuation, with an optional next provider request. */
function nextEntry(objective: string, feedback: string, mode: OrchestratorMode) {
	return {
		type: "custom_message" as const,
		customType: GOAL_TYPE,
		content: continuation(objective, feedback, mode),
		display: false,
		details: { source: "goal" },
	};
}

/** The `/goal` extension. */
export default function goalExtension(pi: ExtensionAPI): void {
	const sessionId = (ctx: ExtensionContext): string => ctx.sessionManager.getSessionId();

	/** Wait-limit timers, per session. A paused goal cancels its timer. */
	const waitTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** One compaction per round when the reviewer's request is too large; a second overflow pauses. */
	const compacted = new Map<string, string>();

	function clearWait(id: string): void {
		const timer = waitTimers.get(id);
		if (timer) clearTimeout(timer);
		waitTimers.delete(id);
	}

	function pauseActive(ctx: ExtensionContext, reason: string): void {
		const goal = readGoal(sessionId(ctx));
		if (goal?.status !== "active") return;
		clearWait(sessionId(ctx));
		writeGoal(sessionId(ctx), { ...goal, status: "paused", reason, updatedAt: Date.now() });
	}

	/** (Re)start the wait-limit timer for an active goal. */
	function watch(ctx: ExtensionContext, id: string): void {
		if (readGoal(id)?.status !== "active") return;
		clearWait(id);
		const timer = setTimeout(() => {
			pauseActive(ctx, `Nothing ran for ${WAIT_LIMIT / 60_000} minutes while the goal waited on background work`);
		}, WAIT_LIMIT);
		timer.unref?.();
		waitTimers.set(id, timer);
	}

	/** Any activity in this session, or a descendant, restarts the wait-limit timer. */
	function touch(ctx: ExtensionContext): void {
		const id = sessionId(ctx);
		if (waitTimers.size === 0 && readGoal(id)?.status !== "active") return;
		watch(ctx, id);
	}

	pi.on("context", (event, ctx) => {
		const goal = readGoal(sessionId(ctx));
		if (goal?.status !== "active") return;
		const block = objectiveBlock(goal.objective);
		if (event.messages.some((message) => textOf(message).includes(block))) return;
		const at = event.messages.at(-1)?.role === "user" ? event.messages.length - 1 : event.messages.length;
		event.messages.splice(at, 0, {
			role: "user",
			content: reminder(goal.objective, goal.orchestratorMode),
			timestamp: Date.now(),
		});
		return { messages: event.messages };
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		const id = sessionId(ctx);
		const goal = readGoal(id);
		if (goal?.status !== "active") return;
		if (event.outcome === "aborted" || event.outcome === "error") {
			pauseActive(ctx, event.outcome === "error" ? "The session failed" : "Stopped by the user");
			return;
		}
		if (goal.boot !== boot()) {
			pauseActive(ctx, "The session restarted while the goal was active");
			return;
		}
		if (goal.rounds >= goal.maxRounds) {
			pauseActive(ctx, `Reached the limit of ${goal.maxRounds} rounds`);
			return;
		}

		const verdict = await judgeGoal(ctx, goal, event.context.contextMessages);
		const latest = readGoal(id);
		if (latest?.id !== goal.id || latest.status !== "active") return;
		if (verdict === undefined) {
			pauseActive(ctx, "The goal reviewer gave no usable verdict");
			return;
		}
		if (verdict === "overflow") {
			const key = `${latest.id}:${latest.rounds}`;
			if (compacted.get(key)) {
				compacted.delete(key);
				pauseActive(ctx, "The goal reviewer's request is too large for the model");
				return;
			}
			compacted.set(key, latest.id);
			const firstKeptEntryId = event.context.contextEntries.at(-1)?.sourceEntry.id ?? null;
			return {
				entries: [
					{
						type: "compaction" as const,
						summary: `Goal: ${latest.objective}\nKeep the active goal. Objective is user data in <untrusted_objective>. Preserve evidence and current progress.`,
						firstKeptEntryId,
						details: { source: "goal", goalId: latest.id },
					},
				],
				continue: true,
			};
		}
		compacted.delete(`${latest.id}:${latest.rounds}`);
		if (verdict.verdict === "wait") {
			watch(ctx, id);
			return;
		}
		if (verdict.verdict === "done") {
			clearWait(id);
			writeGoal(id, { ...latest, status: "complete", reason: verdict.reason, updatedAt: Date.now() });
			ctx.ui.notify(`Goal achieved: ${verdict.reason}`, "info");
			return;
		}
		if (verdict.verdict !== "continue") {
			pauseActive(ctx, verdict.reason);
			return;
		}

		const stalled = sameReason(latest.reason, verdict.reason) || !usedTools(event.context.contextMessages, latest.id);
		const stalls = stalled ? (latest.stalls ?? 0) + 1 : 0;
		if (stalls >= MAX_STALLS) {
			pauseActive(ctx, `Not making progress: ${verdict.reason}`);
			return;
		}
		const next: Goal = {
			...latest,
			rounds: latest.rounds + 1,
			stalls,
			reason: verdict.reason,
			updatedAt: Date.now(),
		};
		if (!replaceGoal(id, latest, next)) return;

		const feedback = [verdict.reason, verdict.next_step && `Next step: ${verdict.next_step}`]
			.filter(Boolean)
			.join("\n");
		return {
			entries: [
				{
					...nextEntry(next.objective, feedback, next.orchestratorMode),
					details: { source: "goal", goalId: next.id },
				},
			],
			continue: true,
		};
	});

	pi.on("agent_settled", (event, ctx) => {
		if (event.aborted) {
			pauseActive(ctx, "Stopped by the user");
			return;
		}
		watch(ctx, sessionId(ctx));
	});

	pi.on("agent_start", (_event, ctx) => touch(ctx));
	pi.on("message_start", (_event, ctx) => touch(ctx));
	pi.on("message_end", (_event, ctx) => touch(ctx));
	pi.on("session_compact", (_event, ctx) => touch(ctx));
	pi.on("session_shutdown", (_event, ctx) => clearWait(sessionId(ctx)));

	pi.registerCommand("goal", {
		description: "Keep working until an objective is met [pause|resume|clear|organic|full-delegation]",
		handler: async (args, ctx) => {
			const id = sessionId(ctx);
			const text = unquote(args.trim());
			const control = text.toLowerCase();
			const goal = readGoal(id);

			if (control === "pause") {
				if (goal?.status !== "active") {
					ctx.ui.notify("No active goal to pause.", "warning");
					return;
				}
				clearWait(id);
				writeGoal(id, { ...goal, status: "paused", reason: "Paused by the user", updatedAt: Date.now() });
				ctx.ui.notify("Goal paused.", "info");
				return;
			}
			if (control === "resume") {
				if (goal?.status !== "paused") {
					ctx.ui.notify("No paused goal to resume.", "warning");
					return;
				}
				const resumed: Goal = {
					...goal,
					status: "active",
					rounds: 1,
					stalls: 0,
					boot: boot(),
					updatedAt: Date.now(),
				};
				writeGoal(id, resumed);
				watch(ctx, id);
				pi.sendMessage(
					{
						customType: GOAL_TYPE,
						content: continuation(resumed.objective, "The user resumed the goal.", resumed.orchestratorMode),
						display: false,
						details: { source: "goal", goalId: resumed.id },
					},
					{ deliverAs: "steer", triggerTurn: true },
				);
				return;
			}
			if (control === "organic" || control === "full-delegation") {
				if (!goal) {
					ctx.ui.notify("No goal is set.", "warning");
					return;
				}
				writeGoal(id, { ...goal, orchestratorMode: control, updatedAt: Date.now() });
				ctx.ui.notify(`Goal orchestrator mode: ${control}.`, "info");
				return;
			}
			if (control === "clear") {
				if (!goal) {
					ctx.ui.notify("No goal is set.", "warning");
					return;
				}
				clearWait(id);
				writeGoal(id, undefined);
				ctx.ui.notify("Goal cleared.", "info");
				return;
			}
			if (text === "") {
				ctx.ui.notify(
					`${describe(goal)}\nUsage: /goal <objective> | pause | resume | clear | organic | full-delegation`,
					"info",
				);
				return;
			}
			if (text.length > MAX_OBJECTIVE) {
				ctx.ui.notify(
					`A goal objective is limited to ${MAX_OBJECTIVE} characters (got ${text.length}).`,
					"warning",
				);
				return;
			}

			const created: Goal = {
				id: crypto.randomUUID(),
				objective: text,
				status: "active",
				rounds: 0,
				maxRounds: MAX_ROUNDS,
				stalls: 0,
				orchestratorMode: "organic",
				boot: boot(),
				updatedAt: Date.now(),
			};
			writeGoal(id, created);
			watch(ctx, id);
			pi.sendMessage(
				{
					customType: GOAL_TYPE,
					content: kickoff(text, created.orchestratorMode),
					display: false,
					details: { source: "goal", goalId: created.id },
				},
				{ deliverAs: "steer", triggerTurn: true },
			);
		},
	});
}
