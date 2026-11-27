/**
 * Worktrees.
 *
 * A worktree is a second checkout of the repository with its own branch, so a change can
 * be made without touching the files of the checkout the session started in. The command
 * creates, enters, and removes worktrees; the tool does the same for the model.
 *
 * Entering a worktree starts a new session whose working directory is the worktree,
 * because a session in Samantha keeps one working directory for its whole life. The new
 * session starts with a handoff message that carries the requests of the session it
 * replaces.
 */

import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	getAgentDir,
	SessionManager,
	type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	branchFor,
	createWorktree,
	findWorktree,
	type GitRunner,
	hasBranchOwner,
	readWorktreeState,
	readWorktrees,
	removeWorktree,
	repositoryId,
	validateName,
	type Worktree,
	type WorktreeRepository,
} from "./git-worktrees.ts";

/** How long a git command may run before it is given up on. */
const GIT_TIMEOUT_MS = 30_000;

/** How many recent requests of the old session the handoff message carries. */
const HANDOFF_REQUESTS = 5;

const WorktreeParams = Type.Object({
	action: Type.Union([Type.Literal("create"), Type.Literal("list"), Type.Literal("remove")], {
		description: "What to do: create a worktree, list the worktrees, or remove one",
	}),
	name: Type.Optional(
		Type.String({
			description:
				"Name of the worktree. Required for create and remove. Letters, digits, dots, dashes, and underscores.",
		}),
	),
	base: Type.Optional(
		Type.String({
			description: "Branch, tag, or commit the new worktree starts from. Defaults to the current HEAD.",
		}),
	),
	force: Type.Optional(Type.Boolean({ description: "Remove the worktree even when it has uncommitted changes" })),
	deleteBranch: Type.Optional(Type.Boolean({ description: "Delete the branch too when removing a worktree" })),
});

/** What the tool reports back to the model. */
interface WorktreeDetails {
	action: "create" | "list" | "remove";
	name?: string;
	path?: string;
	branch?: string;
}

/** Run a git command in the project directory. */
function createRunner(pi: ExtensionAPI, signal?: AbortSignal): GitRunner {
	return async (cwd, args) => {
		try {
			const result = await pi.exec("git", args, { cwd, timeout: GIT_TIMEOUT_MS, signal });
			return { ok: result.code === 0, stdout: result.stdout, stderr: result.stderr };
		} catch (error) {
			return { ok: false, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
		}
	};
}

/** The name of a worktree, which is the name of its directory. */
function worktreeName(worktree: Worktree): string {
	return basename(worktree.path);
}

/** The worktrees as a list of lines. */
function formatWorktrees(repository: WorktreeRepository, cwd: string): string {
	const current = findWorktree(repository, cwd);
	const lines = repository.worktrees.map((worktree) => {
		const name = worktreeName(worktree);
		const branch = worktree.branch ? ` (${worktree.branch})` : " (detached)";
		const where = worktree === current ? " - current session" : "";
		const state = worktree.locked
			? ` - locked${worktree.lockReason ? `: ${worktree.lockReason}` : ""}`
			: worktree.prunable
				? ` - prunable${worktree.pruneReason ? `: ${worktree.pruneReason}` : ""}`
				: "";
		return `- ${name}${branch} at ${worktree.path}${where}${state}`;
	});
	return `Worktrees of ${repository.root}:\n${lines.join("\n")}`;
}

/** The user requests transferred to a replacement worktree session. */
interface HandoffRequests {
	/** The complete text of the original request and the most recent requests. */
	texts: string[];
	/** How many older requests were not transferred. */
	omitted: number;
}

/** The requests of the session that is being replaced, most recent last. */
function handoffRequests(ctx: ExtensionContext): HandoffRequests {
	const all = ctx.sessionManager
		.getBranch()
		.filter((entry): entry is SessionMessageEntry => entry.type === "message" && entry.message.role === "user")
		.map((entry) => {
			if (!("content" in entry.message)) return "";
			const content = entry.message.content;
			if (typeof content === "string") return content;
			return content
				.map((part) => (part.type === "text" ? part.text : ""))
				.join("\n")
				.trim();
		})
		.filter((text) => text.length > 0);
	if (all.length <= HANDOFF_REQUESTS + 1) return { texts: all, omitted: 0 };
	return { texts: [all[0]!, ...all.slice(-HANDOFF_REQUESTS)], omitted: all.length - HANDOFF_REQUESTS - 1 };
}

/** The message that starts the session in the worktree. */
function handoffMessage(ctx: ExtensionContext, worktree: Worktree): { message: string; hasTask: boolean } {
	const name = worktreeName(worktree);
	const requests = handoffRequests(ctx);
	const sections = [
		`The work moved to the git worktree "${name}"${worktree.branch ? ` on branch ${worktree.branch}` : ""} at ${worktree.path}.`,
		"This session now works in that directory. Files of the worktree are addressed relative to it.",
	];
	if (requests.texts.length > 0) {
		sections.push(
			`The requests of the session this one replaces:\n${requests.texts.map((text) => `- ${text}`).join("\n")}`,
		);
		if (requests.omitted > 0) {
			sections.push(
				`${requests.omitted} older request(s) were omitted from this handoff; the original request and the ${HANDOFF_REQUESTS} most recent requests are included in full.`,
			);
		}
	} else {
		sections.push("No user request from the replaced session is available, so no task was transferred.");
	}
	return { message: sections.join("\n\n"), hasTask: requests.texts.length > 0 };
}

/** The directory that holds Samantha-managed worktrees. */
function worktreesRoot(): string {
	return resolve(getAgentDir(), "worktrees");
}

/** The directory that holds the managed worktrees of one repository. */
function repositoryWorktreesRoot(repository: WorktreeRepository): string {
	return resolve(worktreesRoot(), repositoryId(repository));
}

/** The directory a worktree with this name gets. */
function worktreePath(repository: WorktreeRepository, name: string): string {
	return resolve(repositoryWorktreesRoot(repository), name);
}

/** Whether a path still is an existing directory. */
function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** The canonical path used to compare Git and temporary-directory spellings. */
function canonicalPath(path: string): string {
	let current = resolve(path);
	const suffix: string[] = [];
	while (!existsSync(current)) {
		const parent = dirname(current);
		if (parent === current) break;
		suffix.unshift(basename(current));
		current = parent;
	}
	try {
		current = realpathSync.native(current);
	} catch {
		// The resolved path is still a stable comparison key.
	}
	return suffix.length > 0 ? resolve(current, ...suffix) : current;
}

/** Whether a worktree belongs to Samantha's managed directory for this repository. */
function isManagedWorktree(repository: WorktreeRepository, worktree: Worktree): boolean {
	const difference = relative(canonicalPath(repositoryWorktreesRoot(repository)), canonicalPath(worktree.path));
	return (
		difference !== "" &&
		difference !== ".." &&
		!difference.startsWith(`..${sep}`) &&
		!isAbsolute(difference) &&
		!difference.includes(sep)
	);
}

/** Whether two paths point at the same directory. */
function samePath(left: string, right: string): boolean {
	return relative(canonicalPath(left), canonicalPath(right)) === "";
}

/** Whether two worktree records point at the same checkout. */
function sameWorktree(left: Worktree, right: Worktree): boolean {
	return samePath(left.path, right.path);
}

/** A session file prepared for a worktree. */
interface PreparedWorktreeSession {
	sessionFile: string;
	/** Whether a user request was transferred and the replacement can continue automatically. */
	hasTask: boolean;
}

/** Prepare a session that keeps the current model and thinking level. */
function prepareWorktreeSession(ctx: ExtensionCommandContext, worktree: Worktree): PreparedWorktreeSession {
	const handoff = handoffMessage(ctx, worktree);
	const manager = SessionManager.create(worktree.path, ctx.sessionManager.getSessionDir());
	const sessionFile = manager.getSessionFile();
	if (!sessionFile) throw new Error("Could not create a session for the worktree");
	if (ctx.model) manager.appendModelChange(ctx.model.provider, ctx.model.id);
	if (ctx.thinkingLevel) manager.appendThinkingLevelChange(ctx.thinkingLevel);
	manager.appendMessage({ role: "user", content: handoff.message, timestamp: Date.now() });
	return { sessionFile, hasTask: handoff.hasTask };
}

/** Switch to a prepared worktree session and hand the task over to it. */
async function switchToWorktree(
	ctx: ExtensionCommandContext,
	prepared: PreparedWorktreeSession,
	worktree: Worktree,
	summary: string,
): Promise<boolean> {
	if (!isDirectory(worktree.path)) {
		rmSync(prepared.sessionFile, { force: true });
		throw new Error(`The worktree directory no longer exists: ${worktree.path}`);
	}
	let replacementOpened = false;
	try {
		const result = await ctx.switchSession(prepared.sessionFile, {
			withSession: async (replacement) => {
				replacementOpened = true;
				try {
					if (!samePath(replacement.cwd, worktree.path)) {
						throw new Error(
							`The replacement session opened in ${replacement.cwd} instead of the worktree ${worktree.path}; no task was started`,
						);
					}
					if (prepared.hasTask) {
						await replacement.sendMessage(
							{
								customType: "samantha-worktree-handoff",
								content: "Continue the task from the worktree handoff.",
								display: false,
							},
							{ triggerTurn: true },
						);
					}
					replacement.ui.notify(
						`The session now works in the worktree "${worktreeName(worktree)}".${summary}`,
						"info",
					);
				} catch (error) {
					replacement.ui.notify(error instanceof Error ? error.message : String(error), "error");
					throw error;
				}
			},
		});
		if (result.cancelled) {
			rmSync(prepared.sessionFile, { force: true });
			ctx.ui.notify("The session switch was cancelled.", "info");
			return false;
		}
		return true;
	} catch (error) {
		if (replacementOpened) return false;
		rmSync(prepared.sessionFile, { force: true });
		throw error;
	}
}

/** The result of a failed tool call. */
function toolError(message: string): {
	content: Array<{ type: "text"; text: string }>;
	details: undefined;
	isError: true;
} {
	return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** The result of a successful tool call. */
function toolText(
	text: string,
	details: WorktreeDetails,
): {
	content: Array<{ type: "text"; text: string }>;
	details: WorktreeDetails;
} {
	return { content: [{ type: "text", text }], details };
}

export default function worktreeExtension(pi: ExtensionAPI): void {
	const run = createRunner(pi);

	pi.registerTool({
		name: "worktree",
		label: "worktree",
		description:
			"Work in an isolated git worktree: a second checkout of the repository with its own branch. Use it to work on a change without touching the files of the current checkout. Actions: create, list, remove.",
		promptSnippet: "Create, list, or remove a git worktree",
		promptGuidelines: [
			"Use a worktree when a task should not disturb the files of the current checkout, for example a large refactor or an experiment.",
			"Files of a worktree are addressed with absolute paths; the session keeps working in its own directory until the user enters the worktree.",
		],
		parameters: WorktreeParams,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const toolRun = createRunner(pi, signal);
			const repository = await readWorktrees(toolRun, ctx.cwd);
			if (!repository) {
				return toolError(`${ctx.cwd} is not inside a git repository, so it has no worktrees.`);
			}

			if (params.action === "list") {
				return toolText(formatWorktrees(repository, ctx.cwd), { action: "list" });
			}

			const name = params.name?.trim();
			if (!name) {
				return toolError(`The "${params.action}" action needs the name of the worktree.`);
			}

			if (params.action === "create") {
				try {
					validateName(name);
				} catch (error) {
					return toolError(error instanceof Error ? error.message : String(error));
				}
				const path = worktreePath(repository, name);
				if (existsSync(path)) {
					return toolError(`There is already something at ${path}.`);
				}
				try {
					const created = await createWorktree(toolRun, { cwd: ctx.cwd, path, name, base: params.base });
					return toolText(
						[
							`Created the worktree "${name}"${created.branchOrigin === "created" ? ` on branch ${created.branch}` : ` on the existing branch ${created.branch}`} at ${created.path}.`,
							created.branchOrigin === "created"
								? `It starts from ${created.base}. Work on the files there with absolute paths; the user can move the session into it with /worktree.`
								: `It is attached to the existing branch at commit ${created.base}. Samantha did not create that branch, so it will not be deleted with the worktree. Work on the files there with absolute paths; the user can move the session into it with /worktree.`,
						].join("\n"),
						{ action: "create", name, path: created.path, branch: created.branch },
					);
				} catch (error) {
					return toolError(error instanceof Error ? error.message : String(error));
				}
			}

			const worktree = repository.worktrees.find(
				(candidate) =>
					!candidate.main && isManagedWorktree(repository, candidate) && worktreeName(candidate) === name,
			);
			if (!worktree) {
				return toolError(`There is no Samantha-managed worktree named "${name}".`);
			}
			if (worktree.locked) {
				return toolError(
					`The worktree "${name}" is locked by Git${worktree.lockReason ? `: ${worktree.lockReason}` : ""}. Unlock it before removing it.`,
				);
			}
			if (worktree.prunable) {
				return toolError(
					`The worktree "${name}" has a stale Git registration${worktree.pruneReason ? `: ${worktree.pruneReason}` : ""}. Samantha does not prune it automatically because Git's prune affects every stale registration in the repository. Review the result of "git worktree prune --dry-run --verbose" before deciding what to prune.`,
				);
			}
			if (params.deleteBranch && worktree.branch !== branchFor(name)) {
				return toolError(
					`The worktree "${name}" uses branch ${worktree.branch ?? "(none)"}, not ${branchFor(name)}. Its branch cannot be deleted with this worktree.`,
				);
			}
			if (params.deleteBranch && !(await hasBranchOwner(toolRun, worktree.path, name))) {
				return toolError(
					`The branch ${branchFor(name)} was not created by Samantha, so it will not be deleted with the worktree.`,
				);
			}
			const current = findWorktree(repository, ctx.cwd);
			if (current && sameWorktree(current, worktree)) {
				return toolError(
					`The worktree "${name}" is the checkout used by the current session and cannot be removed.`,
				);
			}

			const mainHead = repository.worktrees[0].head;
			if (!mainHead) return toolError("Could not determine the main checkout's commit.");
			let state: { changedFiles: number; commits: number };
			try {
				state = await readWorktreeState(toolRun, {
					path: worktree.path,
					baseCommit: mainHead,
				});
			} catch (error) {
				return toolError(error instanceof Error ? error.message : String(error));
			}
			if (!params.force && (state.changedFiles > 0 || state.commits > 0)) {
				return toolError(
					`The worktree "${name}" has ${state.changedFiles} changed file(s) and ${state.commits} commit(s) ahead of the main checkout. Ask the user before removing it, then call the tool again with force: true.`,
				);
			}
			if (params.force || params.deleteBranch) {
				let confirmed = false;
				try {
					confirmed = await ctx.ui.confirm(
						"Remove worktree",
						`Remove the worktree "${name}" at ${worktree.path}? It has ${state.changedFiles} changed file(s) and ${state.commits} commit(s) ahead of the main checkout.${
							params.deleteBranch && worktree.branch
								? ` The branch ${worktree.branch} will also be deleted.`
								: ""
						}`,
					);
				} catch {
					confirmed = false;
				}
				if (!confirmed) return toolError("The worktree removal was not confirmed.");
			}

			try {
				await removeWorktree(toolRun, {
					cwd: repository.root,
					path: worktree.path,
					name,
					branch: worktree.branch,
					force: params.force,
					deleteBranch: params.deleteBranch,
				});
			} catch (error) {
				return toolError(error instanceof Error ? error.message : String(error));
			}
			return toolText(
				`Removed the worktree "${name}" at ${worktree.path}.${params.deleteBranch && worktree.branch ? ` The branch ${worktree.branch} was deleted.` : ""}`,
				{ action: "remove", name, path: worktree.path, branch: worktree.branch },
			);
		},
	});

	pi.registerCommand("worktree", {
		description: "Create, enter, or remove a git worktree",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();
			const repository = await readWorktrees(run, ctx.cwd);
			if (!repository) {
				ctx.ui.notify(`${ctx.cwd} is not inside a git repository, so it has no worktrees.`, "error");
				return;
			}

			const options = ["Create a new worktree"];
			for (const worktree of repository.worktrees) {
				if (worktree.main || !isManagedWorktree(repository, worktree)) continue;
				const name = worktreeName(worktree);
				const branch = worktree.branch ? ` (${worktree.branch})` : "";
				const state = worktree.locked ? " - locked" : worktree.prunable ? " - prunable" : "";
				if (!worktree.prunable) options.push(`Enter ${name}${branch}${state}`);
				if (!worktree.locked && !worktree.prunable) options.push(`Remove ${name}`);
			}

			const choice = await ctx.ui.select("Worktrees", options);
			if (!choice) return;

			if (choice === "Create a new worktree") {
				const requested = await ctx.ui.input("Name of the worktree", "feature-");
				if (!requested) return;
				const name = requested.trim();
				try {
					validateName(name);
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
					return;
				}
				const path = worktreePath(repository, name);
				if (existsSync(path)) {
					ctx.ui.notify(`There is already something at ${path}.`, "error");
					return;
				}
				try {
					const created = await createWorktree(run, { cwd: ctx.cwd, path, name });
					ctx.ui.notify(
						`Created the worktree "${name}" on ${created.branchOrigin === "created" ? "new" : "existing"} branch ${created.branch} at ${created.path}.`,
						"info",
					);
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				}
				return;
			}

			const name = choice
				.slice(choice.indexOf(" ") + 1)
				.split(" (")[0]!
				.trim();
			const worktree = repository.worktrees.find(
				(candidate) =>
					!candidate.main && isManagedWorktree(repository, candidate) && worktreeName(candidate) === name,
			);
			if (!worktree) {
				ctx.ui.notify(`There is no Samantha-managed worktree named "${name}".`, "error");
				return;
			}

			if (choice.startsWith("Enter ")) {
				if (!isDirectory(worktree.path)) {
					ctx.ui.notify(`The worktree directory no longer exists: ${worktree.path}`, "error");
					return;
				}
				const mainHead = repository.worktrees[0].head;
				if (!mainHead) {
					ctx.ui.notify("Could not determine the main checkout's commit.", "error");
					return;
				}
				let state: { changedFiles: number; commits: number };
				try {
					state = await readWorktreeState(run, {
						path: worktree.path,
						baseCommit: mainHead,
					});
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
					return;
				}
				const summary =
					state.changedFiles > 0 || state.commits > 0
						? ` It has ${state.changedFiles} changed file(s) and ${state.commits} commit(s) ahead of the main checkout.`
						: "";
				let prepared: PreparedWorktreeSession;
				try {
					prepared = prepareWorktreeSession(ctx, worktree);
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
					return;
				}
				try {
					await switchToWorktree(ctx, prepared, worktree, summary);
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				}
				return;
			}

			const current = findWorktree(repository, ctx.cwd);
			if (current && sameWorktree(current, worktree)) {
				ctx.ui.notify(
					`The worktree "${name}" is the checkout used by the current session and cannot be removed.`,
					"error",
				);
				return;
			}
			const mainHead = repository.worktrees[0].head;
			if (!mainHead) {
				ctx.ui.notify("Could not determine the main checkout's commit.", "error");
				return;
			}
			let state: { changedFiles: number; commits: number };
			try {
				state = await readWorktreeState(run, {
					path: worktree.path,
					baseCommit: mainHead,
				});
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				return;
			}
			const changes =
				state.changedFiles > 0 || state.commits > 0
					? ` It has ${state.changedFiles} changed file(s) and ${state.commits} commit(s) ahead of the main checkout; removing it discards them.`
					: "";
			const confirmed = await ctx.ui.confirm(
				"Remove worktree",
				`Remove the worktree "${name}" at ${worktree.path}?${changes} The branch ${worktree.branch ?? "(none)"} is kept.`,
			);
			if (!confirmed) return;
			try {
				await removeWorktree(run, {
					cwd: repository.root,
					path: worktree.path,
					name,
					branch: worktree.branch,
					force: true,
				});
				ctx.ui.notify(
					`Removed the worktree "${name}". The branch ${worktree.branch ?? "(none)"} was kept.`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			}
		},
	});
}
