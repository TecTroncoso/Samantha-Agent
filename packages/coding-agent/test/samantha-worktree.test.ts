import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fauxAssistantMessage, fauxToolCall, type UserMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	branchOwnerRef,
	createWorktree,
	findWorktree,
	type GitRunner,
	hasBranchOwner,
	isInside,
	readWorktreeState,
	readWorktrees,
	removeWorktree,
	repositoryId,
	validateName,
} from "../../../.samantha/extensions/worktree/git-worktrees.ts";
import worktreeExtension from "../../../.samantha/extensions/worktree/index.ts";
import type { ReplacedSessionContext } from "../src/core/extensions/index.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult } from "./suite/harness.ts";

const execFileAsync = promisify(execFile);

/** Run git for real, so the tests use the same plumbing the extension does. */
const runGit: GitRunner = async (cwd, args) => {
	try {
		const result = await execFileAsync("git", args, { cwd });
		return { ok: true, stdout: result.stdout, stderr: result.stderr };
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string; message: string };
		return { ok: false, stdout: failure.stdout ?? "", stderr: failure.stderr ?? failure.message };
	}
};

/** The canonical form of a path, so git's spelling and ours compare equal. */
function canonical(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}

/** A git repository with one commit. */
async function createRepository(): Promise<string> {
	const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-repo-"));
	await runGit(directory, ["init", "-q"]);
	await runGit(directory, ["config", "user.email", "samantha@example.com"]);
	await runGit(directory, ["config", "user.name", "Samantha"]);
	writeFileSync(join(directory, "note.txt"), "hello\n", "utf-8");
	await runGit(directory, ["add", "note.txt"]);
	await runGit(directory, ["commit", "-qm", "first"]);
	return directory;
}

/** The path Samantha uses for a managed worktree of one repository. */
async function managedWorktreePath(repository: string, agentDir: string, name: string): Promise<string> {
	const listed = await readWorktrees(runGit, repository);
	if (!listed) throw new Error("Could not read the repository worktrees");
	return join(agentDir, "worktrees", repositoryId(listed), name);
}

describe("git worktree helpers", () => {
	let repository: string;

	beforeAll(async () => {
		repository = await createRepository();
	});

	afterAll(() => {
		rmSync(repository, { recursive: true, force: true });
	});

	it("reads the worktrees of a repository", async () => {
		const result = await readWorktrees(runGit, repository);
		expect(result).toBeDefined();
		expect(result?.worktrees).toHaveLength(1);
		expect(result?.worktrees[0].main).toBe(true);
	});

	it("namespaces managed paths by repository", async () => {
		const otherRepository = await createRepository();
		const agentDir = mkdtempSync(join(tmpdir(), "samantha-worktree-shared-agent-"));
		let firstPath: string | undefined;
		let secondPath: string | undefined;
		try {
			const first = await readWorktrees(runGit, repository);
			const second = await readWorktrees(runGit, otherRepository);
			if (!first || !second) throw new Error("Could not read the repository worktrees");
			expect(repositoryId(first)).not.toBe(repositoryId(second));

			firstPath = join(agentDir, "worktrees", repositoryId(first), "feature");
			secondPath = join(agentDir, "worktrees", repositoryId(second), "feature");
			const firstCreated = await createWorktree(runGit, { cwd: repository, path: firstPath, name: "feature" });
			const secondCreated = await createWorktree(runGit, {
				cwd: otherRepository,
				path: secondPath,
				name: "feature",
			});

			await removeWorktree(runGit, {
				cwd: repository,
				path: firstPath,
				name: "feature",
				branch: firstCreated.branch,
				deleteBranch: true,
			});

			expect(existsSync(firstPath)).toBe(false);
			expect(existsSync(secondPath)).toBe(true);
			const otherBranch = await runGit(otherRepository, ["rev-parse", "--verify", secondCreated.branch]);
			expect(otherBranch.ok).toBe(true);
		} finally {
			if (firstPath) await runGit(repository, ["worktree", "remove", "--force", firstPath]);
			if (secondPath) {
				await runGit(otherRepository, ["worktree", "remove", "--force", secondPath]);
				await runGit(otherRepository, ["branch", "-D", "samantha/feature"]);
			}
			await runGit(repository, ["branch", "-D", "samantha/feature"]);
			rmSync(otherRepository, { recursive: true, force: true });
			rmSync(agentDir, { recursive: true, force: true });
		}
	});

	it("does not delete a branch that existed before Samantha created the worktree", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-existing-branch-"));
		const name = "existing-owner";
		const branch = `samantha/${name}`;
		const path = join(directory, name);
		try {
			await runGit(repository, ["branch", branch, "HEAD"]);
			const created = await createWorktree(runGit, { cwd: repository, path, name });
			expect(created.branchOrigin).toBe("existing");
			expect(await hasBranchOwner(runGit, path, name)).toBe(false);

			await expect(
				removeWorktree(runGit, { cwd: repository, path, name, branch, deleteBranch: true }),
			).rejects.toThrow("not created by Samantha");
			expect(existsSync(path)).toBe(true);
			const remaining = await runGit(repository, ["rev-parse", "--verify", branch]);
			expect(remaining.ok).toBe(true);
		} finally {
			await runGit(repository, ["worktree", "remove", "--force", path]);
			await runGit(repository, ["branch", "-D", branch]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("requires the per-worktree ownership ref before deleting a branch", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-owner-ref-"));
		const name = "missing-owner";
		const path = join(directory, name);
		try {
			const created = await createWorktree(runGit, { cwd: repository, path, name });
			await runGit(path, ["update-ref", "-d", branchOwnerRef(name)]);
			expect(await hasBranchOwner(runGit, path, name)).toBe(false);

			await expect(
				removeWorktree(runGit, {
					cwd: repository,
					path,
					name,
					branch: created.branch,
					deleteBranch: true,
				}),
			).rejects.toThrow("not created by Samantha");
			expect(existsSync(path)).toBe(true);
			const remaining = await runGit(repository, ["rev-parse", "--verify", created.branch]);
			expect(remaining.ok).toBe(true);
		} finally {
			await runGit(repository, ["worktree", "remove", "--force", path]);
			await runGit(repository, ["branch", "-D", `samantha/${name}`]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("refuses to remove a locked worktree", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-locked-"));
		const name = "locked-owner";
		const path = join(directory, name);
		try {
			await createWorktree(runGit, { cwd: repository, path, name });
			await runGit(repository, ["worktree", "lock", "--reason", "manual hold", path]);

			await expect(removeWorktree(runGit, { cwd: repository, path, name, force: true })).rejects.toThrow(
				"locked by Git",
			);
			expect(existsSync(path)).toBe(true);
			const listed = await readWorktrees(runGit, repository);
			expect(listed?.worktrees.find((worktree) => worktree.branch === `samantha/${name}`)?.locked).toBe(true);
		} finally {
			await runGit(repository, ["worktree", "unlock", path]);
			await runGit(repository, ["worktree", "remove", "--force", path]);
			await runGit(repository, ["branch", "-D", `samantha/${name}`]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("refuses to remove a prunable worktree and never prunes the repository", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-prunable-"));
		const name = "prunable-owner";
		const path = join(directory, name);
		const calls: string[][] = [];
		try {
			await createWorktree(runGit, { cwd: repository, path, name });
			rmSync(path, { recursive: true, force: true });
			const trackingRunner: GitRunner = async (cwd, args) => {
				calls.push(args);
				return runGit(cwd, args);
			};

			await expect(removeWorktree(trackingRunner, { cwd: repository, path, name, force: true })).rejects.toThrow(
				"stale Git registration",
			);
			expect(calls.some((args) => args[0] === "worktree" && args[1] === "prune")).toBe(false);
		} finally {
			await runGit(repository, ["worktree", "prune"]);
			await runGit(repository, ["branch", "-D", `samantha/${name}`]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("rechecks a worktree state immediately before removal", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-state-race-"));
		const name = "state-race";
		const path = join(directory, name);
		try {
			await createWorktree(runGit, { cwd: repository, path, name });
			let lists = 0;
			const racingRunner: GitRunner = async (cwd, args) => {
				const result = await runGit(cwd, args);
				if (result.ok && args[0] === "worktree" && args[1] === "list") {
					lists++;
					if (lists === 1) await runGit(cwd, ["worktree", "lock", path]);
				}
				return result;
			};

			await expect(removeWorktree(racingRunner, { cwd: repository, path, name, force: true })).rejects.toThrow(
				"locked by Git",
			);
			expect(lists).toBeGreaterThan(1);
			expect(existsSync(path)).toBe(true);
		} finally {
			await runGit(repository, ["worktree", "unlock", path]);
			await runGit(repository, ["worktree", "remove", "--force", path]);
			await runGit(repository, ["branch", "-D", `samantha/${name}`]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("parses NUL-delimited records with exotic paths and Git states", async () => {
		const exoticRunner: GitRunner = async (_cwd, args) => {
			if (args[0] === "rev-parse") {
				return { ok: true, stdout: "C:\\repo\\.git\n", stderr: "" };
			}
			return {
				ok: true,
				stdout: [
					"worktree C:\\repo\\odd\nname",
					"HEAD 1111111111111111111111111111111111111111",
					"branch refs/heads/samantha/odd-name",
					"locked manual maintenance",
					"",
					"worktree C:\\repo\\stale",
					"HEAD 2222222222222222222222222222222222222222",
					"prunable gitdir file points to a missing location",
					"",
				].join("\0"),
				stderr: "",
			};
		};

		const result = await readWorktrees(exoticRunner, repository);

		expect(result?.worktrees[0]).toMatchObject({
			path: "C:\\repo\\odd\nname",
			branch: "samantha/odd-name",
			locked: true,
			lockReason: "manual maintenance",
			prunable: false,
		});
		expect(result?.worktrees[1]).toMatchObject({
			path: "C:\\repo\\stale",
			locked: false,
			prunable: true,
			pruneReason: "gitdir file points to a missing location",
		});
	});

	it("reads locked and prunable states from Git", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-states-"));
		const lockedPath = join(directory, "locked");
		const stalePath = join(directory, "stale");
		try {
			const locked = await createWorktree(runGit, { cwd: repository, path: lockedPath, name: "state-locked" });
			await runGit(repository, ["worktree", "lock", "--reason", "manual hold", lockedPath]);
			const lockedList = await readWorktrees(runGit, repository);
			const lockedWorktree = lockedList?.worktrees.find((worktree) => worktree.branch === locked.branch);
			expect(lockedWorktree?.locked).toBe(true);
			expect(lockedWorktree?.lockReason).toBe("manual hold");

			const stale = await createWorktree(runGit, { cwd: repository, path: stalePath, name: "state-stale" });
			rmSync(stalePath, { recursive: true, force: true });
			const staleList = await readWorktrees(runGit, repository);
			const staleWorktree = staleList?.worktrees.find((worktree) => worktree.branch === stale.branch);
			expect(staleWorktree?.prunable).toBe(true);
			expect(staleWorktree?.pruneReason).toContain("non-existent location");

			await runGit(repository, ["worktree", "unlock", lockedPath]);
			await runGit(repository, ["worktree", "prune"]);
			await removeWorktree(runGit, { cwd: repository, path: lockedPath, branch: locked.branch });
		} finally {
			await runGit(repository, ["worktree", "prune"]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("creates a worktree with its own branch and removes it again", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-out-"));
		try {
			const path = join(directory, "created-basic");
			const created = await createWorktree(runGit, { cwd: repository, path, name: "created-basic" });
			expect(created.branch).toBe("samantha/created-basic");
			expect(existsSync(join(path, "note.txt"))).toBe(true);

			const listed = await readWorktrees(runGit, repository);
			expect(listed?.worktrees.map((worktree) => canonical(worktree.path))).toContain(canonical(path));

			const calls: string[][] = [];
			const trackingRunner: GitRunner = async (cwd, args) => {
				calls.push(args);
				return runGit(cwd, args);
			};
			await removeWorktree(trackingRunner, { cwd: repository, path, branch: created.branch });
			const after = await readWorktrees(runGit, repository);
			expect(after?.worktrees.map((worktree) => canonical(worktree.path))).not.toContain(canonical(path));
			expect(calls.some((args) => args[0] === "worktree" && args[1] === "prune")).toBe(false);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("deletes a branch only when it still points at the observed commit", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-delete-"));
		try {
			const path = join(directory, "delete-branch");
			const created = await createWorktree(runGit, { cwd: repository, path, name: "delete-branch" });
			await removeWorktree(runGit, {
				cwd: repository,
				path,
				name: "delete-branch",
				branch: created.branch,
				deleteBranch: true,
			});

			const branch = await runGit(repository, ["rev-parse", "--verify", `refs/heads/${created.branch}`]);
			expect(branch.ok).toBe(false);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("keeps a branch that moved while its worktree was being removed", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-race-"));
		try {
			const path = join(directory, "moving-branch");
			const created = await createWorktree(runGit, { cwd: repository, path, name: "moving-branch" });
			writeFileSync(join(path, "feature.txt"), "feature\n", "utf-8");
			await runGit(path, ["add", "feature.txt"]);
			await runGit(path, ["commit", "-qm", "feature"]);
			const originalHead = (await runGit(repository, ["rev-parse", "HEAD"])).stdout.trim();
			const movedHead = (await runGit(repository, ["rev-parse", `refs/heads/${created.branch}`])).stdout.trim();
			const racingRunner: GitRunner = async (cwd, args) => {
				const result = await runGit(cwd, args);
				if (result.ok && args[0] === "worktree" && args[1] === "remove") {
					await runGit(cwd, ["update-ref", `refs/heads/${created.branch}`, originalHead]);
				}
				return result;
			};

			await expect(
				removeWorktree(racingRunner, {
					cwd: repository,
					path,
					name: "moving-branch",
					branch: created.branch,
					deleteBranch: true,
				}),
			).rejects.toThrow("could not be deleted safely");
			const branch = await runGit(repository, ["rev-parse", "--verify", `refs/heads/${created.branch}`]);
			expect(branch.ok).toBe(true);
			expect(branch.stdout.trim()).toBe(originalHead);
			expect(movedHead).not.toBe(originalHead);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("keeps a branch that becomes checked out in another worktree during removal", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-connected-race-"));
		const path = join(directory, "feature");
		const otherPath = join(directory, "other");
		const branch = "samantha/connected-race";
		try {
			const created = await createWorktree(runGit, { cwd: repository, path, name: "connected-race" });
			let connected = false;
			const racingRunner: GitRunner = async (cwd, args) => {
				const result = await runGit(cwd, args);
				if (result.ok && args[0] === "worktree" && args[1] === "remove" && !connected) {
					connected = true;
					const attached = await runGit(cwd, ["worktree", "add", otherPath, created.branch]);
					expect(attached.ok).toBe(true);
				}
				return result;
			};

			await expect(
				removeWorktree(racingRunner, {
					cwd: repository,
					path,
					name: "connected-race",
					branch: created.branch,
					deleteBranch: true,
				}),
			).rejects.toThrow("checked out in another worktree");
			const remaining = await runGit(repository, ["rev-parse", "--verify", `refs/heads/${branch}`]);
			expect(remaining.ok).toBe(true);
		} finally {
			await runGit(repository, ["worktree", "remove", "--force", otherPath]);
			await runGit(repository, ["branch", "-D", branch]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("restores a branch connected between the final check and deletion", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-delete-race-"));
		const path = join(directory, "feature");
		const otherPath = join(directory, "other");
		const branch = "samantha/delete-race";
		try {
			const created = await createWorktree(runGit, { cwd: repository, path, name: "delete-race" });
			const originalOid = (
				await runGit(repository, ["rev-parse", "--verify", `refs/heads/${branch}`])
			).stdout.trim();
			let connected = false;
			const racingRunner: GitRunner = async (cwd, args) => {
				if (!connected && args[0] === "update-ref" && args[1] === "-d" && args[2] === `refs/heads/${branch}`) {
					connected = true;
					const attached = await runGit(cwd, ["worktree", "add", otherPath, branch]);
					expect(attached.ok).toBe(true);
				}
				return runGit(cwd, args);
			};

			await expect(
				removeWorktree(racingRunner, {
					cwd: repository,
					path,
					name: "delete-race",
					branch: created.branch,
					deleteBranch: true,
				}),
			).rejects.toThrow("checked out in another worktree");

			const remaining = await runGit(repository, ["rev-parse", "--verify", branch]);
			expect(remaining.ok).toBe(true);
			expect(remaining.stdout.trim()).toBe(originalOid);
			const otherHead = await runGit(otherPath, ["rev-parse", "--verify", "HEAD"]);
			expect(otherHead.ok).toBe(true);
		} finally {
			await runGit(repository, ["worktree", "remove", "--force", otherPath]);
			await runGit(repository, ["branch", "-D", branch]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("fails when the branch is recreated concurrently after deletion", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-recreate-race-"));
		const path = join(directory, "feature");
		const branch = "samantha/recreate-race";
		try {
			const created = await createWorktree(runGit, { cwd: repository, path, name: "recreate-race" });
			const originalOid = (
				await runGit(repository, ["rev-parse", "--verify", `refs/heads/${branch}`])
			).stdout.trim();
			const treeOid = (await runGit(repository, ["rev-parse", "--verify", "HEAD^{tree}"])).stdout.trim();
			const replacement = await runGit(repository, ["commit-tree", treeOid, "-p", originalOid, "-m", "replacement"]);
			expect(replacement.ok).toBe(true);
			const replacementOid = replacement.stdout.trim();
			expect(replacementOid).not.toBe(originalOid);

			const racingRunner: GitRunner = async (cwd, args) => {
				const result = await runGit(cwd, args);
				if (result.ok && args[0] === "update-ref" && args[1] === "-d" && args[2] === `refs/heads/${branch}`) {
					const recreated = await runGit(cwd, ["update-ref", `refs/heads/${branch}`, replacementOid, ""]);
					expect(recreated.ok).toBe(true);
				}
				return result;
			};

			await expect(
				removeWorktree(racingRunner, {
					cwd: repository,
					path,
					name: "recreate-race",
					branch: created.branch,
					deleteBranch: true,
				}),
			).rejects.toThrow("recreated concurrently");

			const remaining = await runGit(repository, ["rev-parse", "--verify", `refs/heads/${branch}`]);
			expect(remaining.ok).toBe(true);
			expect(remaining.stdout.trim()).toBe(replacementOid);
		} finally {
			await runGit(repository, ["worktree", "remove", "--force", path]);
			await runGit(repository, ["branch", "-D", branch]);
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("fails closed when the worktree state cannot be read", async () => {
		const failingRunner: GitRunner = async () => ({
			ok: false,
			stdout: "",
			stderr: "status failed",
		});

		await expect(readWorktreeState(failingRunner, { path: repository, baseCommit: "HEAD" })).rejects.toThrow(
			"git status failed",
		);
	});

	it("rejects an option-like worktree base", async () => {
		await expect(
			createWorktree(runGit, {
				cwd: repository,
				path: join(repository, "unsafe-base"),
				name: "unsafe-base",
				base: "--no-checkout",
			}),
		).rejects.toThrow("cannot start with an option prefix");
	});

	it("selects the deepest worktree that contains the current directory", async () => {
		const nestedPath = join(repository, ".samantha", "worktrees", "nested");
		const created = await createWorktree(runGit, { cwd: repository, path: nestedPath, name: "nested" });
		try {
			const listed = await readWorktrees(runGit, repository);
			const current = listed ? findWorktree(listed, nestedPath) : undefined;
			expect(current ? canonical(current.path) : undefined).toBe(canonical(created.path));
		} finally {
			await removeWorktree(runGit, { cwd: repository, path: nestedPath, branch: created.branch });
		}
	});

	it("treats a child whose name starts with two dots as inside the worktree", async () => {
		const directory = mkdtempSync(join(tmpdir(), "samantha-worktree-contained-"));
		try {
			const path = join(directory, "feature");
			const created = await createWorktree(runGit, { cwd: repository, path, name: "contained" });
			const hiddenChild = join(path, "..hidden");
			mkdirSync(hiddenChild);

			const listed = await readWorktrees(runGit, repository);
			const worktree = listed?.worktrees.find((candidate) => canonical(candidate.path) === canonical(created.path));
			expect(worktree).toBeDefined();
			expect(isInside(worktree!, hiddenChild)).toBe(true);
			expect(listed ? findWorktree(listed, hiddenChild)?.path : undefined).toBe(worktree?.path);
			expect(isInside(worktree!, join(directory, "outside"))).toBe(false);

			rmSync(hiddenChild, { recursive: true, force: true });
			await removeWorktree(runGit, { cwd: repository, path, branch: created.branch });
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("rejects names that are not safe for a directory", () => {
		expect(() => validateName("feature/x")).toThrow();
		expect(() => validateName("../escape")).toThrow();
		expect(() => validateName("")).toThrow();
		expect(() => validateName("feature..name")).toThrow();
		expect(() => validateName("feature.")).toThrow();
		expect(() => validateName("feature.lock")).toThrow();
		expect(() => validateName("CON")).toThrow();
		expect(() => validateName("feature-1")).not.toThrow();
	});
});

describe("worktree tool", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "samantha-worktree-agent-"));
	let previousAgentDir: string | undefined;

	beforeAll(() => {
		previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		if (previousAgentDir === undefined) {
			delete process.env.SAMANTHA_CODING_AGENT_DIR;
		} else {
			process.env.SAMANTHA_CODING_AGENT_DIR = previousAgentDir;
		}
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("lists, creates, and removes a worktree", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);
			const path = await managedWorktreePath(harness.tempDir, agentDir, "feature");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("worktree", { action: "list" }), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("worktree", { action: "create", name: "feature" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("worktree", { action: "remove", name: "feature" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("use the worktree");

			const results = harness.session.messages.filter(
				(message) => message.role === "toolResult" && message.toolName === "worktree",
			);
			expect(results).toHaveLength(3);
			expect(getMessageText(results[0])).toContain("Worktrees of");
			expect(getMessageText(results[1])).toContain('Created the worktree "feature"');
			expect(getMessageText(results[2])).toContain('Removed the worktree "feature"');
			expect(existsSync(path)).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("enters a worktree with a session that works in it", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "enter-me");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "enter-me" });

			let switchedTo: string | undefined;
			let replacementNotice = "";
			let oldContextNotifications = 0;
			let handoffTurns = 0;
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) =>
						title === "Worktrees" ? options.find((option) => option.startsWith("Enter ")) : undefined,
					notify: () => {
						oldContextNotifications++;
					},
				}),
				commandContextActions: {
					waitForIdle: async () => {},
					newSession: async () => ({ cancelled: false }),
					fork: async () => ({ cancelled: false }),
					navigateTree: async () => ({ cancelled: false }),
					switchSession: async (sessionPath, options) => {
						switchedTo = sessionPath;
						await options?.withSession?.({
							cwd: path,
							sendMessage: async () => {
								handoffTurns++;
							},
							ui: {
								notify: (message: string) => {
									replacementNotice = message;
								},
							},
						} as unknown as ReplacedSessionContext);
						return { cancelled: false };
					},
					reload: async () => {},
				},
			});

			await harness.session.prompt("/worktree");
			await harness.session.waitForIdle();

			expect(switchedTo).toBeDefined();
			expect(oldContextNotifications).toBe(0);
			expect(handoffTurns).toBe(0);
			expect(replacementNotice).toContain('The session now works in the worktree "enter-me"');
			const replacement = SessionManager.open(switchedTo!);
			expect(canonical(replacement.getCwd())).toBe(canonical(path));
			const handoff = replacement
				.buildSessionContext()
				.messages.find(
					(message): message is UserMessage => message.role === "user" && typeof message.content === "string",
				)?.content;
			expect(handoff).toContain('The work moved to the git worktree "enter-me"');
			expect(replacement.buildSessionContext().model).toEqual({
				provider: harness.getModel().provider,
				modelId: harness.getModel().id,
			});
			expect(replacement.buildSessionContext().thinkingLevel).toBe(harness.session.thinkingLevel);
		} finally {
			harness.cleanup();
		}
	});

	it("transfers the original and recent requests without truncating them", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "handoff");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "handoff" });
			const longRequest = `${"context ".repeat(80)}DO_NOT_MODIFY_MIGRATIONS`;
			const requests = [
				"ORIGINAL_TASK",
				"second request",
				longRequest,
				"fourth request",
				"fifth request",
				"sixth request",
				"latest request",
			];
			for (const request of requests) {
				harness.sessionManager.appendMessage({ role: "user", content: request, timestamp: Date.now() });
			}

			let switchedTo: string | undefined;
			let handoffTurns = 0;
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) =>
						title === "Worktrees" ? options.find((option) => option.startsWith("Enter ")) : undefined,
					notify: () => {},
				}),
				commandContextActions: {
					waitForIdle: async () => {},
					newSession: async () => ({ cancelled: false }),
					fork: async () => ({ cancelled: false }),
					navigateTree: async () => ({ cancelled: false }),
					switchSession: async (sessionPath, options) => {
						switchedTo = sessionPath;
						await options?.withSession?.({
							cwd: path,
							sendMessage: async () => {
								handoffTurns++;
							},
							ui: { notify: () => {} },
						} as unknown as ReplacedSessionContext);
						return { cancelled: false };
					},
					reload: async () => {},
				},
			});

			await harness.session.prompt("/worktree");
			await harness.session.waitForIdle();

			expect(switchedTo).toBeDefined();
			expect(handoffTurns).toBe(1);
			const replacement = SessionManager.open(switchedTo!);
			const handoff = replacement
				.buildSessionContext()
				.messages.find(
					(message): message is UserMessage => message.role === "user" && typeof message.content === "string",
				)?.content;
			expect(handoff).toContain("ORIGINAL_TASK");
			expect(handoff).toContain(longRequest);
			expect(handoff).toContain("latest request");
			expect(handoff).toContain("1 older request(s) were omitted");
		} finally {
			harness.cleanup();
		}
	});

	it("does not start a turn when the replacement session opens in the wrong directory", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "wrong-cwd");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "wrong-cwd" });
			harness.sessionManager.appendMessage({
				role: "user",
				content: "continue this task",
				timestamp: Date.now(),
			});

			let handoffTurns = 0;
			let replacementError = "";
			let oldContextNotifications = 0;
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) =>
						title === "Worktrees" ? options.find((option) => option.startsWith("Enter ")) : undefined,
					notify: () => {
						oldContextNotifications++;
					},
				}),
				commandContextActions: {
					waitForIdle: async () => {},
					newSession: async () => ({ cancelled: false }),
					fork: async () => ({ cancelled: false }),
					navigateTree: async () => ({ cancelled: false }),
					switchSession: async (_sessionPath, options) => {
						await options?.withSession?.({
							cwd: harness.tempDir,
							sendMessage: async () => {
								handoffTurns++;
							},
							ui: {
								notify: (message: string) => {
									replacementError = message;
								},
							},
						} as unknown as ReplacedSessionContext);
						return { cancelled: false };
					},
					reload: async () => {},
				},
			});

			await harness.session.prompt("/worktree");
			await harness.session.waitForIdle();

			expect(handoffTurns).toBe(0);
			expect(oldContextNotifications).toBe(0);
			expect(replacementError).toContain("instead of the worktree");
		} finally {
			harness.cleanup();
		}
	});

	it("removes the prepared session when the switch is cancelled", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "cancelled");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "cancelled" });

			let preparedSession: string | undefined;
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) =>
						title === "Worktrees" ? options.find((option) => option.startsWith("Enter ")) : undefined,
					notify: () => {},
				}),
				commandContextActions: {
					waitForIdle: async () => {},
					newSession: async () => ({ cancelled: false }),
					fork: async () => ({ cancelled: false }),
					navigateTree: async () => ({ cancelled: false }),
					switchSession: async (sessionPath) => {
						preparedSession = sessionPath;
						return { cancelled: true };
					},
					reload: async () => {},
				},
			});

			await harness.session.prompt("/worktree");
			await harness.session.waitForIdle();

			expect(preparedSession).toBeDefined();
			expect(existsSync(preparedSession!)).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("requires confirmation before a forced removal", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "forced");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "forced" });
			writeFileSync(join(path, "note.txt"), "changed\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("worktree", { action: "remove", name: "forced", force: true }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("remove the worktree");
			let result = getToolResult(harness, "worktree");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("not confirmed");
			expect(existsSync(path)).toBe(true);

			await harness.session.bindExtensions({
				uiContext: createTestUiContext({ confirm: async () => true }),
			});
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("worktree", { action: "remove", name: "forced", force: true }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("remove the worktree with approval");
			result = getToolResult(harness, "worktree");
			expect(result.isError).toBe(false);
			expect(existsSync(path)).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("keeps a branch that existed before the worktree was created", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		let path: string | undefined;
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);
			await runGit(harness.tempDir, ["branch", "samantha/tool-existing", "HEAD"]);

			path = await managedWorktreePath(harness.tempDir, agentDir, "tool-existing");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("worktree", { action: "create", name: "tool-existing" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(
					fauxToolCall("worktree", { action: "remove", name: "tool-existing", deleteBranch: true }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("use the existing branch");

			const results = harness.session.messages.filter(
				(message) => message.role === "toolResult" && message.toolName === "worktree",
			);
			expect(results).toHaveLength(2);
			expect(getMessageText(results[0])).toContain("existing branch");
			expect(getMessageText(results[1])).toContain("not created by Samantha");
			expect(existsSync(path)).toBe(true);
			const branch = await runGit(harness.tempDir, ["rev-parse", "--verify", "refs/heads/samantha/tool-existing"]);
			expect(branch.ok).toBe(true);
		} finally {
			if (path) await runGit(harness.tempDir, ["worktree", "remove", "--force", path]);
			await runGit(harness.tempDir, ["branch", "-D", "samantha/tool-existing"]);
			harness.cleanup();
		}
	});

	it("requires confirmation before deleting a worktree branch", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "branch-delete");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "branch-delete" });
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("worktree", { action: "remove", name: "branch-delete", deleteBranch: true }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("delete the branch");
			let result = getToolResult(harness, "worktree");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("not confirmed");
			expect(existsSync(path)).toBe(true);

			await harness.session.bindExtensions({
				uiContext: createTestUiContext({ confirm: async () => true }),
			});
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("worktree", { action: "remove", name: "branch-delete", deleteBranch: true }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("delete the branch with approval");
			result = getToolResult(harness, "worktree");
			expect(result.isError).toBe(false);
			expect(existsSync(path)).toBe(false);
			const branch = await runGit(harness.tempDir, ["rev-parse", "--verify", "refs/heads/samantha/branch-delete"]);
			expect(branch.ok).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("refuses to remove a worktree with changes", async () => {
		const harness = await createHarness({ extensionFactories: [worktreeExtension] });
		try {
			await runGit(harness.tempDir, ["init", "-q"]);
			await runGit(harness.tempDir, ["config", "user.email", "samantha@example.com"]);
			await runGit(harness.tempDir, ["config", "user.name", "Samantha"]);
			writeFileSync(join(harness.tempDir, "note.txt"), "hello\n", "utf-8");
			await runGit(harness.tempDir, ["add", "note.txt"]);
			await runGit(harness.tempDir, ["commit", "-qm", "first"]);

			const path = await managedWorktreePath(harness.tempDir, agentDir, "dirty");
			await createWorktree(runGit, { cwd: harness.tempDir, path, name: "dirty" });
			writeFileSync(join(path, "note.txt"), "changed\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("worktree", { action: "remove", name: "dirty" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("remove the worktree");

			const result = getToolResult(harness, "worktree");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("changed file(s)");
			expect(existsSync(path)).toBe(true);
		} finally {
			harness.cleanup();
		}
	});
});
