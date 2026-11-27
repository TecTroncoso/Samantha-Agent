/**
 * Git worktree operations.
 *
 * A worktree is a second checkout of the same repository with its own branch, so a change
 * can be made without touching the files of the checkout the session started in. This
 * module is the git plumbing; the extension above it decides what the user sees.
 */

import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** The result of one git command. */
export interface GitResult {
	/** Whether the command finished with exit code 0. */
	ok: boolean;
	stdout: string;
	stderr: string;
}

/** Runs a git command in a directory and returns its output. */
export type GitRunner = (cwd: string, args: string[], signal?: AbortSignal) => Promise<GitResult>;

/** One checkout of the repository. */
export interface Worktree {
	/** Absolute path of the checkout. */
	path: string;
	/** Branch checked out in it, when it is not detached. */
	branch?: string;
	/** Commit the checkout is at. */
	head?: string;
	/** Whether this is the main checkout of the repository. */
	main: boolean;
	/** Whether git has the checkout locked. */
	locked: boolean;
	/** Why git has the checkout locked, when Git provided a reason. */
	lockReason?: string;
	/** Whether git considers the checkout prunable, usually because its directory is gone. */
	prunable: boolean;
	/** Why git considers the checkout prunable, when Git provided a reason. */
	pruneReason?: string;
}

/** The worktrees of one repository. */
export interface WorktreeRepository {
	/** Path of the main checkout. */
	root: string;
	/** Absolute path of the repository's common Git directory. */
	commonDir: string;
	/** Every checkout git knows about, main first. */
	worktrees: Worktree[];
}

/** Whether a worktree branch was created by Samantha or already existed. */
export type BranchOrigin = "created" | "existing";

/** The branch prefix of the branches Samantha creates for worktrees. */
export const BRANCH_PREFIX = "samantha/";

/** The per-worktree refs that prove Samantha created a branch. */
const BRANCH_OWNER_REF_PREFIX = "refs/worktree/samantha/branch-created/";

/** Parse the output of `git worktree list --porcelain -z`. */
function parseWorktrees(output: string): Worktree[] {
	const worktrees: Worktree[] = [];
	let current:
		| {
				path?: string;
				branch?: string;
				head?: string;
				locked?: boolean;
				lockReason?: string;
				prunable?: boolean;
				pruneReason?: string;
		  }
		| undefined;

	const flush = (): void => {
		if (!current?.path) {
			current = undefined;
			return;
		}
		worktrees.push({
			path: current.path,
			branch: current.branch,
			head: current.head,
			main: worktrees.length === 0,
			locked: current.locked ?? false,
			...(current.lockReason ? { lockReason: current.lockReason } : {}),
			prunable: current.prunable ?? false,
			...(current.pruneReason ? { pruneReason: current.pruneReason } : {}),
		});
		current = undefined;
	};

	for (const line of output.split("\0")) {
		if (line === "") {
			flush();
			continue;
		}
		const separator = line.indexOf(" ");
		const key = separator === -1 ? line : line.slice(0, separator);
		const value = separator === -1 ? "" : line.slice(separator + 1);
		switch (key) {
			case "worktree":
				current = { ...current, path: value };
				break;
			case "HEAD":
				current = { ...current, head: value };
				break;
			case "branch":
				current = { ...current, branch: value.replace(/^refs\/heads\//, "") };
				break;
			case "locked":
				current = { ...current, locked: true, lockReason: value || undefined };
				break;
			case "prunable":
				current = { ...current, prunable: true, pruneReason: value || undefined };
				break;
			default:
				break;
		}
	}
	flush();
	return worktrees;
}

/** Read the worktrees of the repository the given directory belongs to. */
export async function readWorktrees(run: GitRunner, cwd: string): Promise<WorktreeRepository | undefined> {
	const result = await run(cwd, ["worktree", "list", "--porcelain", "-z"]);
	if (!result.ok) return undefined;
	const worktrees = parseWorktrees(result.stdout);
	if (worktrees.length === 0) return undefined;
	const commonDirResult = await run(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!commonDirResult.ok) return undefined;
	const commonDir = commonDirResult.stdout.trim();
	if (!commonDir) return undefined;
	return { root: worktrees[0].path, commonDir, worktrees };
}

/**
 * The canonical form of a path, so two spellings of the same directory compare equal.
 * Git prints the long form of a path on Windows, while the session may hold the short
 * one that the temporary directory gave it. Missing suffixes are kept under the
 * canonical nearest existing ancestor so stale worktree registrations still compare.
 */
function canonical(path: string): string {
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

/** A stable directory name for one Git repository. */
export function repositoryId(repository: WorktreeRepository): string {
	return createHash("sha256").update(canonical(repository.commonDir)).digest("hex");
}

/** Whether the directory is inside the worktree. */
export function isInside(worktree: Worktree, cwd: string): boolean {
	const difference = relative(canonical(worktree.path), canonical(cwd));
	return difference === "" || (difference !== ".." && !difference.startsWith(`..${sep}`) && !isAbsolute(difference));
}

/** The worktree the directory belongs to, if any. */
export function findWorktree(repository: WorktreeRepository, cwd: string): Worktree | undefined {
	let current: Worktree | undefined;
	for (const worktree of repository.worktrees) {
		if (!isInside(worktree, cwd)) continue;
		if (!current || canonical(worktree.path).length > canonical(current.path).length) current = worktree;
	}
	return current;
}

/** Check that a name can be used for a worktree directory and a branch. */
export function validateName(name: string): void {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)) {
		throw new Error(
			`Invalid worktree name "${name}": use letters, digits, dots, dashes, and underscores, up to 64 characters`,
		);
	}
	if (name.includes("..") || name.endsWith(".") || name.toLowerCase().endsWith(".lock")) {
		throw new Error(`Invalid worktree name "${name}": it cannot contain "..", end with a dot, or end with ".lock"`);
	}
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
		throw new Error(`Invalid worktree name "${name}": it is reserved on Windows`);
	}
}

/** The branch a worktree with this name uses. */
export function branchFor(name: string): string {
	return `${BRANCH_PREFIX}${name}`;
}

/** The per-worktree ref that records that Samantha created the branch. */
export function branchOwnerRef(name: string): string {
	return `${BRANCH_OWNER_REF_PREFIX}${name}`;
}

/** Whether the worktree has proof that Samantha created its branch. */
export async function hasBranchOwner(run: GitRunner, path: string, name: string): Promise<boolean> {
	const result = await run(path, ["rev-parse", "--verify", "--quiet", branchOwnerRef(name)]);
	return result.ok && result.stdout.trim() !== "";
}

/** Create a worktree with its own branch, or attach it to the branch when it already exists. */
export async function createWorktree(
	run: GitRunner,
	options: { cwd: string; path: string; name: string; base?: string },
): Promise<{ path: string; branch: string; base: string; branchOrigin: BranchOrigin }> {
	const branch = branchFor(options.name);
	const base = options.base ?? "HEAD";
	if (base.startsWith("-")) {
		throw new Error(`Invalid worktree base "${base}": it cannot start with an option prefix`);
	}
	const exists = await run(options.cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
	if (exists.ok && options.base !== undefined) {
		throw new Error(
			`Worktree branch ${branch} already exists, so its base cannot be changed; omit base to attach to the existing branch`,
		);
	}
	const branchOrigin: BranchOrigin = exists.ok ? "existing" : "created";
	const args = exists.ok
		? ["worktree", "add", options.path, branch]
		: ["worktree", "add", "-b", branch, options.path, "--", base];
	const result = await run(options.cwd, args);
	if (!result.ok) {
		const detail = result.stderr.trim() || result.stdout.trim() || "unknown error";
		throw new Error(`git worktree add failed: ${detail}`);
	}
	if (branchOrigin === "created") {
		const head = await run(options.path, ["rev-parse", "--verify", `refs/heads/${branch}`]);
		if (!head.ok) {
			throw new Error(`The worktree was created, but its branch ownership could not be recorded`);
		}
		const marked = await run(options.path, ["update-ref", branchOwnerRef(options.name), head.stdout.trim(), ""]);
		if (!marked.ok) {
			const detail = marked.stderr.trim() || marked.stdout.trim() || "unknown error";
			throw new Error(`The worktree was created, but its branch ownership could not be recorded: ${detail}`);
		}
	}
	const actualBase = exists.ok ? exists.stdout.trim() : base;
	return { path: options.path, branch, base: actualBase, branchOrigin };
}

/** Find a listed worktree by path, regardless of how Git and the caller spell it. */
function findListedWorktree(repository: WorktreeRepository, path: string): Worktree | undefined {
	const canonicalPath = canonical(path);
	return repository.worktrees.find((worktree) => canonical(worktree.path) === canonicalPath);
}

/** Restore a deleted branch without overwriting one recreated concurrently. */
async function restoreDeletedBranch(
	run: GitRunner,
	cwd: string,
	branchRef: string,
	branchOid: string,
): Promise<GitResult> {
	const restored = await run(cwd, ["update-ref", branchRef, branchOid, ""]);
	if (restored.ok) return restored;
	const current = await run(cwd, ["rev-parse", "--verify", branchRef]);
	return current.ok ? current : restored;
}

/** Remove a worktree, and optionally the branch it used. */
export async function removeWorktree(
	run: GitRunner,
	options: {
		cwd: string;
		path: string;
		name?: string;
		branch?: string;
		force?: boolean;
		deleteBranch?: boolean;
	},
): Promise<void> {
	const initialRepository = await readWorktrees(run, options.cwd);
	if (!initialRepository) {
		throw new Error("Could not read the repository worktrees before removal");
	}
	const initial = findListedWorktree(initialRepository, options.path);
	if (!initial) {
		throw new Error("Could not find the worktree in Git before removal");
	}
	if (initial.locked) {
		throw new Error(`The worktree is locked by Git${initial.lockReason ? `: ${initial.lockReason}` : ""}`);
	}
	if (initial.prunable) {
		throw new Error(
			`The worktree has a stale Git registration${initial.pruneReason ? `: ${initial.pruneReason}` : ""}`,
		);
	}

	let branchRef: string | undefined;
	let branchOid: string | undefined;
	const name = options.name;
	const branch = options.branch;
	if (options.deleteBranch) {
		if (!name || !branch) {
			throw new Error("Deleting a worktree branch requires its name and branch");
		}
		if (branch !== branchFor(name) || initial.branch !== branch) {
			throw new Error(`Branch ${branch} is not the branch owned by worktree ${name}`);
		}
		if (!(await hasBranchOwner(run, initial.path, name))) {
			throw new Error(`Branch ${branch} was not created by Samantha and will not be deleted`);
		}
		branchRef = `refs/heads/${branch}`;
		const branchResult = await run(options.cwd, ["rev-parse", "--verify", branchRef]);
		if (!branchResult.ok) {
			const detail = branchResult.stderr.trim() || branchResult.stdout.trim() || "unknown error";
			throw new Error(`Could not read branch ${branch}: ${detail}`);
		}
		branchOid = branchResult.stdout.trim();
	}

	const latestRepository = await readWorktrees(run, options.cwd);
	if (!latestRepository) {
		throw new Error("Could not recheck the repository worktrees before removal");
	}
	const latest = findListedWorktree(latestRepository, options.path);
	if (!latest) {
		throw new Error("The worktree changed before it could be removed");
	}
	if (latest.locked) {
		throw new Error(`The worktree is locked by Git${latest.lockReason ? `: ${latest.lockReason}` : ""}`);
	}
	if (latest.prunable) {
		throw new Error(
			`The worktree has a stale Git registration${latest.pruneReason ? `: ${latest.pruneReason}` : ""}`,
		);
	}
	if (options.deleteBranch) {
		if (!name || !branch) {
			throw new Error("Deleting a worktree branch requires its name and branch");
		}
		if (latest.branch !== branch || !(await hasBranchOwner(run, latest.path, name))) {
			throw new Error(`The worktree or its branch ownership changed before removal`);
		}
	}

	const args = ["worktree", "remove"];
	if (options.force) args.push("--force");
	args.push(options.path);
	const result = await run(options.cwd, args);
	if (!result.ok) {
		const detail = result.stderr.trim() || result.stdout.trim() || "unknown error";
		throw new Error(`git worktree remove failed: ${detail}`);
	}
	if (branchRef && branchOid) {
		const remaining = await readWorktrees(run, options.cwd);
		if (!remaining) {
			throw new Error(`The worktree was removed, but branch ${options.branch} could not be deleted safely`);
		}
		if (remaining.worktrees.some((worktree) => worktree.branch === options.branch)) {
			throw new Error(
				`The worktree was removed, but branch ${options.branch} is checked out in another worktree and could not be deleted safely`,
			);
		}

		const deleted = await run(options.cwd, ["update-ref", "-d", branchRef, branchOid]);
		if (!deleted.ok) {
			const detail = deleted.stderr.trim() || deleted.stdout.trim() || "unknown error";
			throw new Error(
				`The worktree was removed, but branch ${options.branch} could not be deleted safely: ${detail}`,
			);
		}

		const afterDeletion = await readWorktrees(run, options.cwd);
		const branchInUse = afterDeletion?.worktrees.some((worktree) => worktree.branch === options.branch) ?? false;
		if (!afterDeletion || branchInUse) {
			const restored = await restoreDeletedBranch(run, options.cwd, branchRef, branchOid);
			if (!restored.ok) {
				const detail = restored.stderr.trim() || restored.stdout.trim() || "unknown error";
				throw new Error(
					`The worktree was removed, but branch ${options.branch} was deleted and could not be restored: ${detail}`,
				);
			}
			if (branchInUse) {
				throw new Error(
					`The worktree was removed, but branch ${options.branch} is checked out in another worktree and could not be deleted safely`,
				);
			}
			throw new Error(`The worktree was removed, but branch ${options.branch} could not be deleted safely`);
		}

		const currentBranch = await run(options.cwd, ["rev-parse", "--verify", "--quiet", branchRef]);
		if (currentBranch.ok) {
			throw new Error(
				`The worktree was removed, but branch ${options.branch} was recreated concurrently and was not deleted`,
			);
		}
		if (currentBranch.stderr.trim()) {
			const detail = currentBranch.stderr.trim();
			throw new Error(
				`The worktree was removed, but the final state of branch ${options.branch} could not be verified: ${detail}`,
			);
		}
	}
}

/** The work in a worktree: files that changed and commits it has ahead of the main checkout. */
export async function readWorktreeState(
	run: GitRunner,
	options: { path: string; baseCommit: string },
): Promise<{ changedFiles: number; commits: number }> {
	const status = await run(options.path, ["status", "--porcelain"]);
	if (!status.ok) {
		const detail = status.stderr.trim() || status.stdout.trim() || "unknown error";
		throw new Error(`git status failed: ${detail}`);
	}
	const changedFiles = status.stdout.split("\n").filter((line) => line.trim() !== "").length;
	const ahead = await run(options.path, ["rev-list", "--count", `${options.baseCommit}..HEAD`]);
	if (!ahead.ok) {
		const detail = ahead.stderr.trim() || ahead.stdout.trim() || "unknown error";
		throw new Error(`git rev-list failed: ${detail}`);
	}
	const commits = Number.parseInt(ahead.stdout.trim(), 10);
	if (!Number.isFinite(commits)) throw new Error("git rev-list returned an invalid commit count");
	return { changedFiles, commits };
}
