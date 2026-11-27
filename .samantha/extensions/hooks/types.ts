/**
 * Types for the user hooks that run shell commands around the agent's work.
 */

/** The events a hook can be attached to. */
export type HookEventName =
	| "PreToolUse"
	| "PostToolUse"
	| "UserPromptSubmit"
	| "SessionStart"
	| "Stop"
	| "PreCompact"
	| "SessionEnd"
	| "SubagentStop"
	| "TaskCreated"
	| "InstructionsLoaded"
	| "Notification";

/** Where a hook definition came from. */
export type HookOrigin = "project" | "user";

/** One configured hook: a command and the tools it applies to. */
export interface HookDefinition {
	/** The event the hook runs on. */
	event: HookEventName;
	/** The command to run in the project directory. */
	command: string;
	/** Tool names the hook applies to. Absent or "*" means every tool. */
	matcher?: string;
	/** How long the command may run, in seconds. */
	timeoutSeconds?: number;
	/** Where the definition came from. */
	origin: HookOrigin;
}

/** What the hook decided about the work it watched. */
export interface HookDecision {
	/**
	 * "deny" blocks the tool call, "ask" sends it to the user, and "block" stops the prompt or
	 * the turn. A hook can only restrict the work; it never widens the permissions.
	 */
	decision?: "deny" | "ask" | "block";
	/** Why the hook decided that. */
	reason?: string;
	/** Context for the model, delivered with the next request. */
	additionalContext?: string;
}

/** The JSON the hook receives as input. */
export interface HookInput {
	/** The session the hook runs in. */
	session_id: string;
	/** The working directory of the session. */
	cwd: string;
	/** The event that fired the hook. */
	hook_event_name: HookEventName;
	/** The tool the hook watched, for the tool events. */
	tool_name?: string;
	/** The arguments of that tool call. */
	tool_input?: unknown;
	/** The output of that tool call, for PostToolUse. */
	tool_response?: unknown;
	/** The text the user sent, for UserPromptSubmit. */
	prompt?: string;
	/** True when the Stop hook already kept the turn alive once. */
	stop_hook_active?: boolean;
	/** Why the compaction runs, for PreCompact, or why the session ends, for SessionEnd. */
	reason?: string;
	/** True when the aborted turn is retried after the compaction, for PreCompact. */
	will_retry?: boolean;
	/** The instruction files that were loaded, for InstructionsLoaded. */
	files?: string[];
	/** The text of the notification, for Notification. */
	message?: string;
}
