/**
 * Git context gathered for the commit and review commands.
 *
 * The commands run the git commands themselves so the model starts with the state of the
 * repository already in the prompt, instead of spending a turn running them.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The largest diff the commands put in a prompt. Bigger diffs are cut with a note. */
const MAX_DIFF_CHARS = 60_000;

/** How long a git command may run before it is given up on. */
const GIT_TIMEOUT_MS = 20_000;

/** The state of the repository, as far as the commands need it. */
export interface GitContext {
	/** Whether the directory is inside a git work tree. */
	isRepository: boolean;
	/** The branch that is checked out. */
	branch?: string;
	/** The short status of the working tree, one line per change. */
	status?: string;
	/** The files that changed against HEAD. */
	changedFiles: string[];
	/** The diff against HEAD, cut at {@link MAX_DIFF_CHARS}. */
	diff?: string;
	/** The subjects of the recent commits. */
	log?: string;
	/** Whether the working tree has changes that are not committed. */
	hasChanges: boolean;
}

/** The result of one git command. */
export interface GitOutput {
	ok: boolean;
	stdout: string;
}

/** Run a git command in the project directory. */
export async function runGitCommand(pi: ExtensionAPI, cwd: string, args: string[]): Promise<GitOutput> {
	try {
		const result = await pi.exec("git", args, { cwd, timeout: GIT_TIMEOUT_MS });
		return { ok: result.code === 0, stdout: result.stdout };
	} catch {
		return { ok: false, stdout: "" };
	}
}

/** The paths of the files that changed against HEAD, including the ones that are not tracked. */
function changedFileNames(status: string): string[] {
	return status
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.map((line) => line.slice(3).trim())
		.map((entry) => entry.replace(/^.* -> /, ""));
}

/** Read the state of the repository. */
export async function gatherGitContext(pi: ExtensionAPI, cwd: string): Promise<GitContext> {
	const inside = await runGitCommand(pi, cwd, ["rev-parse", "--is-inside-work-tree"]);
	if (!inside.ok || inside.stdout.trim() !== "true") {
		return { isRepository: false, changedFiles: [], hasChanges: false };
	}

	const [branch, status, diff, log] = await Promise.all([
		runGitCommand(pi, cwd, ["branch", "--show-current"]),
		runGitCommand(pi, cwd, ["status", "--short"]),
		runGitCommand(pi, cwd, ["diff", "HEAD"]),
		runGitCommand(pi, cwd, ["log", "--oneline", "-10"]),
	]);

	const statusText = status.stdout.trim();
	const fullDiff = diff.stdout;
	return {
		isRepository: true,
		branch: branch.stdout.trim() || undefined,
		status: statusText || undefined,
		changedFiles: changedFileNames(statusText),
		diff: fullDiff.length > MAX_DIFF_CHARS ? `${fullDiff.slice(0, MAX_DIFF_CHARS)}\n[diff cut here]` : fullDiff,
		log: log.stdout.trim() || undefined,
		hasChanges: statusText.length > 0,
	};
}

/** The repository state as a block of text for a prompt. */
export function formatGitContext(context: GitContext): string {
	const sections: string[] = [];
	if (context.branch) sections.push(`Branch: ${context.branch}`);
	if (context.status) sections.push(`Working tree status:\n${context.status}`);
	if (context.diff) sections.push(`Changes against HEAD:\n${context.diff}`);
	if (context.log) sections.push(`Recent commits:\n${context.log}`);
	return sections.join("\n\n");
}
