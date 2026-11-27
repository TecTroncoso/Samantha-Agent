/**
 * Rewind.
 *
 * `/rewind` puts the files the session changed back to their state at an earlier user message,
 * and can move the conversation back to that message as well: the transcript returns to the
 * point before the reply and the message goes back into the editor, so it can be sent again.
 *
 * File changes are recorded before `edit`, `write`, and `patch` runs. Changes made by shell
 * commands, by subagent processes, or outside the session are not recorded; use git for those.
 */

import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	isToolCallEventType,
	type MessageEndEvent,
	type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { type Checkpoint, CheckpointStore, hashPrompt, type RestoreAction } from "./store.ts";

/** The path headers of an OpenCode-style patch. */
const PATCH_FILE_HEADER = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/;
const PATCH_MOVE_HEADER = /^\*\*\* Move to:\s*(.+)$/;

/** A checkpoint paired with the user message entry it came from. */
interface CheckpointPair {
	checkpoint: Checkpoint;
	entry: SessionMessageEntry;
}

/** The text of a user message, without images. */
function messageText(message: MessageEndEvent["message"]): string {
	if (message.role !== "user") return "";
	if (typeof message.content === "string") return message.content;
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/** Resolve a tool path against the session directory, expanding a leading `~`. */
function resolveToolPath(cwd: string, input: string): string {
	const path =
		input === "~"
			? homedir()
			: input.startsWith("~/") || input.startsWith("~\\")
				? join(homedir(), input.slice(2))
				: input;
	return resolve(cwd, path);
}

/** Every file an OpenCode-style patch adds, changes, deletes, or moves to. */
function patchPaths(input: Record<string, unknown>): string[] {
	const text = typeof input.patch === "string" ? input.patch : typeof input.input === "string" ? input.input : "";
	const paths: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const header = PATCH_FILE_HEADER.exec(line) ?? PATCH_MOVE_HEADER.exec(line);
		if (header) paths.push(header[1].trim());
	}
	return paths;
}

/** The user messages on the current branch, oldest first. */
function branchUserEntries(ctx: ExtensionContext): SessionMessageEntry[] {
	return ctx.sessionManager
		.getBranch()
		.filter((entry): entry is SessionMessageEntry => entry.type === "message" && entry.message.role === "user");
}

/**
 * How long after a checkpoint its user entry can be appended. The entry follows the
 * checkpoint by milliseconds; the margin only matters for a paused process.
 */
const ENTRY_MATCH_WINDOW_MS = 2000;

/**
 * Pair checkpoints with user entries, newest first. A checkpoint is written just before
 * its entry is appended, so its entry is never older than the checkpoint. Matching from
 * the newest checkpoint and skipping an entry once claimed keeps a checkpoint of an
 * abandoned branch from taking the entry of the current one, and vice versa.
 */
function pairCheckpoints(checkpoints: Checkpoint[], entries: SessionMessageEntry[]): CheckpointPair[] {
	const pairs: CheckpointPair[] = [];
	const claimed = new Set<string>();
	for (let index = checkpoints.length - 1; index >= 0; index--) {
		const checkpoint = checkpoints[index];
		const created = Date.parse(checkpoint.createdAt);
		let match: SessionMessageEntry | undefined;
		let distance = Number.POSITIVE_INFINITY;
		for (const entry of entries) {
			if (claimed.has(entry.id) || hashPrompt(messageText(entry.message)) !== checkpoint.promptHash) continue;
			const delta = Date.parse(entry.timestamp) - created;
			if (delta < 0 || delta > ENTRY_MATCH_WINDOW_MS || delta >= distance) continue;
			match = entry;
			distance = delta;
		}
		if (!match) continue;
		claimed.add(match.id);
		pairs.unshift({ checkpoint, entry: match });
	}
	return pairs;
}

/** How a path reads in the project. */
function displayPath(path: string, cwd: string): string {
	const relativePath = relative(cwd, path);
	return relativePath && !relativePath.startsWith("..") && !relativePath.includes(":") ? relativePath : path;
}

function checkpointLabel(checkpoint: Checkpoint, index: number): string {
	const date = new Date(checkpoint.createdAt);
	const time = Number.isNaN(date.getTime())
		? ""
		: `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	const text = checkpoint.prompt || "(no text)";
	const shortened = text.length > 90 ? `${text.slice(0, 89)}…` : text;
	return `#${index + 1}  ${time}  ${shortened}`.replace(/\s+/g, " ").trim();
}

/** The files a rewind would change, one per line. */
function formatPlan(actions: RestoreAction[], cwd: string): string {
	const lines = actions
		.slice(0, 12)
		.map((action) => `  ${action.kind === "delete" ? "delete " : "restore"}  ${displayPath(action.path, cwd)}`);
	if (actions.length > lines.length) lines.push(`  and ${actions.length - lines.length} more`);
	return lines.join("\n");
}

export default function rewindExtension(pi: ExtensionAPI): void {
	let store: CheckpointStore | undefined;
	let failure: string | undefined;
	let failureReported = false;

	function noteFailure(ctx: ExtensionContext, error: unknown): void {
		failure = error instanceof Error ? error.message : String(error);
		if (failureReported) return;
		failureReported = true;
		ctx.ui.notify(`Checkpoints are off: ${failure}`, "warning");
	}

	pi.on("session_start", async (_event, ctx) => {
		// Checkpoints exist for the command to use, so only record them where it can run.
		if (!ctx.hasUI) return;
		try {
			store = await CheckpointStore.open(
				join(getAgentDir(), "checkpoints", ctx.sessionManager.getSessionId()),
				ctx.cwd,
			);
			failure = undefined;
			failureReported = false;
		} catch (error) {
			store = undefined;
			failure = error instanceof Error ? error.message : String(error);
		}
	});

	pi.on("message_end", async (event, ctx) => {
		if (event.message.role !== "user" || !store) return;
		try {
			await store.begin(messageText(event.message));
		} catch (error) {
			noteFailure(ctx, error);
		}
	});

	pi.on("tool_call", async (event, ctx) => {
		if (!store) return;
		try {
			if (isToolCallEventType("edit", event) || isToolCallEventType("write", event)) {
				await store.track(resolveToolPath(store.cwd, event.input.path));
				return;
			}
			if (isToolCallEventType<"patch", Record<string, unknown>>("patch", event)) {
				for (const path of patchPaths(event.input)) {
					await store.track(resolveToolPath(store.cwd, path));
				}
			}
		} catch (error) {
			noteFailure(ctx, error);
		}
	});

	pi.registerCommand("rewind", {
		description: "Restore files and conversation to an earlier checkpoint",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify("Rewind needs the interactive UI.", "error");
				return;
			}
			if (!store) {
				ctx.ui.notify(
					failure ? `Checkpoints are unavailable: ${failure}` : "Checkpoints are unavailable in this session.",
					"error",
				);
				return;
			}

			try {
				await ctx.waitForIdle();
				const pairs = pairCheckpoints(store.list(), branchUserEntries(ctx));
				if (pairs.length === 0) {
					ctx.ui.notify("There are no checkpoints in this session yet.", "info");
					return;
				}

				const labels = pairs.map((pair, index) => checkpointLabel(pair.checkpoint, index));
				const label = await ctx.ui.select("Rewind to a checkpoint", labels);
				if (!label) return;
				const pair = pairs[labels.indexOf(label)];
				if (!pair) return;

				const choice = await ctx.ui.select(`Rewind to "${pair.checkpoint.prompt || "(no text)"}"`, [
					"Files and conversation",
					"Conversation only",
					"Files only",
					"Cancel",
				]);
				if (!choice || choice === "Cancel") return;

				const files = choice === "Files and conversation" || choice === "Files only";
				const conversation = choice === "Files and conversation" || choice === "Conversation only";

				let actions: RestoreAction[] = [];
				if (files) {
					actions = await store.plan(pair.checkpoint.id);
					if (actions.length > 0) {
						const confirmed = await ctx.ui.confirm(
							"Restore files",
							`Restore ${actions.length} file(s) to this checkpoint?\n\n${formatPlan(actions, ctx.cwd)}`,
						);
						if (!confirmed) return;
					}
				}

				if (conversation) {
					if (ctx.sessionManager.getLeafId() === pair.entry.id) {
						ctx.ui.notify("The conversation is already at that message.", "info");
					} else {
						const result = await ctx.navigateTree(pair.entry.id, { summarize: false });
						if (result.cancelled) {
							ctx.ui.notify("Rewind cancelled.", "info");
							return;
						}
					}
				}

				if (!files) {
					ctx.ui.notify("Rewound the conversation. The message is back in the editor.", "info");
					return;
				}
				if (actions.length === 0) {
					ctx.ui.notify("The files already match that checkpoint.", "info");
					return;
				}
				const result = await store.restore(pair.checkpoint.id);
				const message = [`Restored ${result.restored.length} file(s).`];
				if (result.failed.length > 0) {
					const failures = result.failed
						.map((file) => `${displayPath(file.path, ctx.cwd)} (${file.message})`)
						.join(", ");
					message.push(`${result.failed.length} file(s) could not be restored: ${failures}`);
				}
				ctx.ui.notify(message.join(" "), result.failed.length > 0 ? "warning" : "info");
			} catch (error) {
				ctx.ui.notify(`Rewind failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});
}
