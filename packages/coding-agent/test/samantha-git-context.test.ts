import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	registerCommitCommand,
	registerSecurityReviewCommand,
} from "../../../.samantha/extensions/git-commands/index.ts";
import { createHarness, getUserTexts } from "./suite/harness.ts";

let agentDir: string;
let previousAgentDir: string | undefined;

/** Run a git command in the given directory. */
function git(cwd: string, args: string[]): void {
	execFileSync("git", args, { cwd, stdio: "ignore" });
}

/** Turn the harness directory into a repository with one commit and one pending change. */
function createRepository(cwd: string): void {
	git(cwd, ["init", "-q"]);
	git(cwd, ["config", "user.email", "samantha@example.com"]);
	git(cwd, ["config", "user.name", "Samantha"]);
	writeFileSync(join(cwd, "app.txt"), "first\n", "utf-8");
	git(cwd, ["add", "app.txt"]);
	git(cwd, ["commit", "-q", "-m", "Add the app"]);
	writeFileSync(join(cwd, "app.txt"), "second\n", "utf-8");
}

/** Commit the pending change, leaving a clean working tree. */
function commitPendingChange(cwd: string): void {
	git(cwd, ["add", "app.txt"]);
	git(cwd, ["commit", "-q", "-m", "Update the app"]);
}

describe("git commands", () => {
	beforeAll(() => {
		agentDir = mkdtempSync(join(tmpdir(), "samantha-agent-"));
		const skillDir = join(agentDir, "skills", "security-review");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(skillDir, "SKILL.md"),
			"---\nname: security-review\ndescription: Review the changes\n---\n\nFollow the security methodology.\n",
			"utf-8",
		);
		previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;
	});

	beforeEach(() => {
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

	it("hands the state of the repository to the model", async () => {
		const harness = await createHarness({ extensionFactories: [registerCommitCommand] });
		try {
			createRepository(harness.tempDir);
			harness.setResponses([fauxAssistantMessage("committed")]);
			await harness.session.prompt("/commit");
			await harness.session.waitForIdle();

			const [message] = getUserTexts(harness);
			expect(message).toContain("Create a git commit for the current changes.");
			expect(message).toContain("Repository state");
			expect(message).toContain("Changes against HEAD:");
			expect(message).toContain("-first");
			expect(message).toContain("+second");
			expect(message).toContain("Never use `git add -A`");
		} finally {
			harness.cleanup();
		}
	});

	it("does nothing when the working tree is clean", async () => {
		const harness = await createHarness({ extensionFactories: [registerCommitCommand] });
		try {
			createRepository(harness.tempDir);
			commitPendingChange(harness.tempDir);
			harness.setResponses([fauxAssistantMessage("done")]);
			await harness.session.prompt("/commit");
			await harness.session.waitForIdle();

			expect(getUserTexts(harness)).toHaveLength(0);
			expect(harness.getPendingResponseCount()).toBe(1);
		} finally {
			harness.cleanup();
		}
	});

	it("runs the security review skill with the diff already in the prompt", async () => {
		const harness = await createHarness({ extensionFactories: [registerSecurityReviewCommand] });
		try {
			createRepository(harness.tempDir);
			harness.setResponses([fauxAssistantMessage("reviewed")]);
			await harness.session.prompt("/security-review");
			await harness.session.waitForIdle();

			const [message] = getUserTexts(harness);
			expect(message).toContain("Follow the security methodology.");
			expect(message).toContain("Repository state");
			expect(message).toContain("Changes against HEAD (staged and unstaged):");
			expect(message).toContain("+second");
		} finally {
			harness.cleanup();
		}
	});

	it("reviews the last commit when the working tree is clean", async () => {
		const harness = await createHarness({ extensionFactories: [registerSecurityReviewCommand] });
		try {
			createRepository(harness.tempDir);
			commitPendingChange(harness.tempDir);
			harness.setResponses([fauxAssistantMessage("reviewed")]);
			await harness.session.prompt("/security-review");
			await harness.session.waitForIdle();

			const [message] = getUserTexts(harness);
			expect(message).toContain("Changes in the last commit:");
			expect(message).toContain("+second");
		} finally {
			harness.cleanup();
		}
	});
});
