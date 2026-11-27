/**
 * Git commands.
 *
 * Two commands that gather the state of the repository themselves and hand it to the model, so
 * the model does not spend a turn running git to find it:
 *
 *   /commit            writes the commit
 *   /security-review   reviews the changes for security problems
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir, stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { formatGitContext, gatherGitContext, runGitCommand } from "./git-context.ts";

const COMMIT_INSTRUCTIONS = `Create a git commit for the current changes.

1. Analyze the changes above and draft a concise one or two sentence commit message focused on why the change was made. Follow the repository's existing commit style.
2. Stage the relevant files by name. Never use \`git add -A\` or \`git add .\`, which can include secrets or large binaries.
3. Create a NEW commit. Never amend unless the user explicitly asks. Never skip hooks with \`--no-verify\` or bypass signing. If a hook fails, fix the underlying issue and create a new commit.
4. Do not push. Do not update the git config. Do not commit files that likely contain secrets such as \`.env\` or credentials; warn the user if they asked for them.

If there are no changes, say so instead of creating an empty commit. When done, report the commit hash and message.`;

/** The prompt used when the skill file cannot be read. */
const FALLBACK_REVIEW_INSTRUCTIONS = `Review the changes below for security vulnerabilities that were newly introduced by this change. Focus on concrete, exploitable issues with a clear attack path.

Look for input validation, authentication and authorization, cryptography and secrets, code execution, and data exposure. For each candidate, record the file, the line, a short exploit scenario, and the fix. Drop the candidates without a concrete attack path.

Output markdown and nothing else: one block per finding with the severity, the confidence, the description, the exploit scenario, and the recommendation. Report High and Medium findings only.`;

/** Read the review methodology from the skill file. */
function readReviewInstructions(): string {
	// The agent directory is read on every call: the environment can point it somewhere else.
	const skillPath = join(getAgentDir(), "skills", "security-review", "SKILL.md");
	try {
		return stripFrontmatter(readFileSync(skillPath, "utf-8")).trim();
	} catch {
		return FALLBACK_REVIEW_INSTRUCTIONS;
	}
}

/** Register the command that writes the commit. */
export function registerCommitCommand(pi: ExtensionAPI): void {
	pi.registerCommand("commit", {
		description: "Create a git commit for the current changes",
		handler: async (_args, ctx) => {
			const context = await gatherGitContext(pi, ctx.cwd);
			if (!context.isRepository) {
				ctx.ui.notify(`${ctx.cwd} is not inside a git repository.`, "error");
				return;
			}
			if (!context.hasChanges) {
				ctx.ui.notify("The working tree has no changes to commit.", "info");
				return;
			}
			pi.sendUserMessage(`${COMMIT_INSTRUCTIONS}\n\n## Repository state\n\n${formatGitContext(context)}`);
		},
	});
}

/** Register the command that reviews the changes for security problems. */
export function registerSecurityReviewCommand(pi: ExtensionAPI): void {
	pi.registerCommand("security-review", {
		description: "Review the pending changes for security vulnerabilities",
		handler: async (_args, ctx) => {
			const context = await gatherGitContext(pi, ctx.cwd);
			if (!context.isRepository) {
				ctx.ui.notify(`${ctx.cwd} is not inside a git repository.`, "error");
				return;
			}

			let diff = context.diff ?? "";
			let diffLabel = "Changes against HEAD (staged and unstaged):";
			if (!context.hasChanges) {
				const last = await runGitCommand(pi, ctx.cwd, ["diff", "HEAD~1..HEAD"]);
				if (!last.ok || last.stdout.trim() === "") {
					ctx.ui.notify("The working tree has no changes and there is no previous commit to review.", "info");
					return;
				}
				diff = last.stdout;
				diffLabel = "Changes in the last commit:";
			}

			const state = [
				context.branch ? `Branch: ${context.branch}` : "",
				context.status ? `Working tree status:\n${context.status}` : "",
				`${diffLabel}\n${diff}`,
				context.log ? `Recent commits:\n${context.log}` : "",
			]
				.filter((section) => section !== "")
				.join("\n\n");

			pi.sendUserMessage(`${readReviewInstructions()}\n\n## Repository state\n\n${state}`);
		},
	});
}

export default function gitCommandsExtension(pi: ExtensionAPI): void {
	registerCommitCommand(pi);
	registerSecurityReviewCommand(pi);
}
