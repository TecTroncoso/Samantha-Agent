import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import permissionsExtension from "../../../.samantha/extensions/permissions/index.ts";
import { commandMatches, matchPathPattern } from "../../../.samantha/extensions/permissions/matchers.ts";
import { findShadowedRules } from "../../../.samantha/extensions/permissions/shadowed.ts";
import { createHarness, getToolResult } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-permissions-agent-"));

const bashTool: AgentTool = {
	name: "bash",
	label: "Bash",
	description: "Runs a shell command",
	parameters: Type.Object({ command: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "ran" }], details: {} }),
};

const powershellTool: AgentTool = {
	name: "powershell",
	label: "PowerShell",
	description: "Runs a PowerShell command",
	parameters: Type.Object({ command: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "ran" }], details: {} }),
};

/** Write the permission rules the extension reads from the agent directory. */
function writeRules(rules: unknown): void {
	const directory = process.env.SAMANTHA_CODING_AGENT_DIR ?? agentDir;
	writeFileSync(join(directory, "permissions.json"), JSON.stringify({ rules }), "utf-8");
}

/** Write the whole permission file the extension reads from the agent directory. */
function writeConfig(config: unknown): void {
	const directory = process.env.SAMANTHA_CODING_AGENT_DIR ?? agentDir;
	writeFileSync(join(directory, "permissions.json"), JSON.stringify(config), "utf-8");
}

describe("permission matchers", () => {
	it("matches a command pattern against every segment of a chained command", () => {
		expect(commandMatches("rm -rf*", "ls && rm -rf /tmp/build")).toBe(true);
		expect(commandMatches("rm -rf*", "ls -la")).toBe(false);
		expect(commandMatches("git push:*", "git push origin main")).toBe(true);
		expect(commandMatches("git push:*", "git push")).toBe(true);
	});

	it("matches a path pattern against the absolute path and the path relative to the project", () => {
		const cwd = join(tmpdir(), "samantha-permissions-project");
		expect(matchPathPattern("**/.env", join(cwd, ".env"), cwd)).toBe(true);
		expect(matchPathPattern("**/.env", join(cwd, "config", ".env"), cwd)).toBe(true);
		expect(matchPathPattern("*.env", join(cwd, "config", ".env"), cwd)).toBe(true);
		expect(matchPathPattern("src/**", join(cwd, "src", "core", "file.ts"), cwd)).toBe(true);
		expect(matchPathPattern("src/**", join(cwd, "docs", "file.md"), cwd)).toBe(false);
	});
});

describe("permission gate", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(join(agentDir, "permissions.json"), { force: true });
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("blocks a call that a rule denies", async () => {
		writeRules([{ tool: "write", pattern: "**/secrets.txt", behavior: "deny" }]);
		const harness = await createHarness({ extensionFactories: [permissionsExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: join(harness.tempDir, "secrets.txt"), content: "x" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("Permission denied");
		} finally {
			harness.cleanup();
		}
	});

	it("blocks a call that needs approval when there is no interactive UI", async () => {
		writeRules([{ tool: "bash", pattern: "npm publish*", behavior: "ask" }]);
		const harness = await createHarness({ extensionFactories: [permissionsExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "npm publish" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("publish");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("no interactive UI");
		} finally {
			harness.cleanup();
		}
	});

	it("lets a call through when a rule allows it", async () => {
		writeRules([{ tool: "bash", behavior: "allow" }]);
		const writingTool: AgentTool = {
			name: "write",
			label: "Write",
			description: "Writes a file",
			parameters: Type.Object({ path: Type.String(), content: Type.String() }),
			execute: async (_id, params) => {
				// The plain AgentTool type does not narrow the arguments; the schema does.
				const input = params as { path: string };
				return {
					content: [{ type: "text", text: `wrote ${input.path}` }],
					details: {},
				};
			},
		};
		const harness = await createHarness({ extensionFactories: [permissionsExtension], tools: [writingTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: join(harness.tempDir, "note.txt"), content: "x" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			expect(result.isError).toBeFalsy();
			expect(JSON.stringify(result.content)).toContain("wrote");
		} finally {
			harness.cleanup();
		}
	});

	it("applies the built-in defaults when no rule file exists", async () => {
		const harness = await createHarness({ extensionFactories: [permissionsExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf build" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("clean the build");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("no interactive UI");
		} finally {
			harness.cleanup();
		}
	});

	it("asks before a shell command removes a worktree or force-deletes its branch", async () => {
		const harness = await createHarness({
			extensionFactories: [permissionsExtension],
			tools: [bashTool, powershellTool],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("bash", { command: "git worktree remove --force .samantha/worktrees/feature" }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(fauxToolCall("bash", { command: "git branch -D feature" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("bash", { command: "git update-ref -d refs/heads/samantha/feature" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("powershell", { command: "git branch --delete --force feature" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("remove the worktree");

			const results = harness.session.messages.filter(
				(message): message is ToolResultMessage =>
					message.role === "toolResult" && (message.toolName === "bash" || message.toolName === "powershell"),
			);
			expect(results).toHaveLength(4);
			expect(results.every((result) => result.isError)).toBe(true);
			expect(results.every((result) => JSON.stringify(result.content).includes("no interactive UI"))).toBe(true);
		} finally {
			harness.cleanup();
		}
	});

	it("handles the /permissions command without calling the model", async () => {
		const harness = await createHarness({ extensionFactories: [permissionsExtension] });
		try {
			harness.setResponses([fauxAssistantMessage("should not run")]);
			await harness.session.prompt("/permissions");

			// The command was handled by the extension, so the queued response is untouched.
			expect(harness.getPendingResponseCount()).toBe(1);
			expect(harness.session.messages.some((message) => message.role === "assistant")).toBe(false);
		} finally {
			harness.cleanup();
		}
	});
});

/** A tool that stands in for the patch tool, so the gate sees the call without touching files. */
const patchTool: AgentTool = {
	name: "patch",
	label: "Patch",
	description: "Applies a patch",
	parameters: Type.Object({ patch: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "patched" }], details: {} }),
};

/** Run one patch call through the permission gate and return its tool result. */
async function runPatch(patch: string): Promise<{ isError: boolean; text: string }> {
	const harness = await createHarness({
		extensionFactories: [permissionsExtension],
		tools: [patchTool],
		initialActiveToolNames: ["patch"],
	});
	try {
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("patch", { patch }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("apply the patch");

		const result = getToolResult(harness, "patch");
		return { isError: !!result.isError, text: JSON.stringify(result.content) };
	} finally {
		harness.cleanup();
	}
}
const UPDATE_PATCH = "*** Begin Patch\n*** Update File: src/app.ts\n@@\n-old\n+new\n*** End Patch";
const ADD_PATCH = "*** Begin Patch\n*** Add File: secrets.txt\n+secret\n*** End Patch";
const DELETE_PATCH = "*** Begin Patch\n*** Delete File: src/app.ts\n*** End Patch";

describe("patch permissions", () => {
	let patchAgentDir: string;

	beforeAll(() => {
		patchAgentDir = mkdtempSync(join(tmpdir(), "samantha-patch-permissions-agent-"));
		process.env.SAMANTHA_CODING_AGENT_DIR = patchAgentDir;
	});

	afterEach(() => {
		rmSync(join(patchAgentDir, "permissions.json"), { force: true });
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(patchAgentDir, { recursive: true, force: true });
	});

	it("applies the read rules to a patch that updates a file", async () => {
		writeRules([{ tool: "read", pattern: ".env*", behavior: "deny" }]);

		const result = await runPatch("*** Begin Patch\n*** Update File: .env\n@@\n-old\n+new\n*** End Patch");

		expect(result.isError).toBe(true);
		expect(result.text).toContain("Permission denied");
	});

	it("applies the write rules to a patch that adds a file", async () => {
		writeRules([{ tool: "write", pattern: "**/secrets.txt", behavior: "deny" }]);

		const result = await runPatch(ADD_PATCH);

		expect(result.isError).toBe(true);
		expect(result.text).toContain("Permission denied");
	});

	it("applies the write rules to every patch operation", async () => {
		writeRules([{ tool: "write", behavior: "deny" }]);

		const result = await runPatch(UPDATE_PATCH);

		expect(result.isError).toBe(true);
		expect(result.text).toContain("Permission denied");
	});

	it("asks before a patch deletes a file", async () => {
		const result = await runPatch(DELETE_PATCH);

		expect(result.isError).toBe(true);
		expect(result.text).toContain("no interactive UI");
	});

	it("limits a rule to one patch operation", async () => {
		writeRules([{ tool: "patch", operation: "delete", behavior: "deny" }]);

		const deleted = await runPatch(DELETE_PATCH);
		expect(deleted.isError).toBe(true);
		expect(deleted.text).toContain("Permission denied");

		const updated = await runPatch(UPDATE_PATCH);
		expect(updated.isError).toBe(false);
	});

	it("rejects a rule with an unknown operation", async () => {
		writeRules([{ tool: "patch", operation: "destroy", behavior: "deny" }]);

		const result = await runPatch(UPDATE_PATCH);

		// The broken rule is ignored, so the call goes through.
		expect(result.isError).toBe(false);
	});
});

/** A tool that writes a file, so the gate sees the path without touching the disk. */
const writingTool: AgentTool = {
	name: "write",
	label: "Write",
	description: "Writes a file",
	parameters: Type.Object({ path: Type.String(), content: Type.String() }),
	execute: async (_id, params) => {
		const input = params as { path: string };
		return { content: [{ type: "text", text: `wrote ${input.path}` }], details: {} };
	},
};

/** A tool that runs a command in a working directory. */
const shellTool: AgentTool = {
	name: "bash",
	label: "Bash",
	description: "Runs a shell command",
	parameters: Type.Object({ command: Type.String(), cwd: Type.Optional(Type.String()) }),
	execute: async () => ({ content: [{ type: "text", text: "ran" }], details: {} }),
};

describe("external directories", () => {
	let outsideDir: string;
	let externalAgentDir: string;

	beforeAll(() => {
		externalAgentDir = mkdtempSync(join(tmpdir(), "samantha-external-agent-"));
		process.env.SAMANTHA_CODING_AGENT_DIR = externalAgentDir;
		outsideDir = mkdtempSync(join(tmpdir(), "samantha-outside-"));
	});

	afterEach(() => {
		rmSync(join(externalAgentDir, "permissions.json"), { force: true });
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(externalAgentDir, { recursive: true, force: true });
		rmSync(outsideDir, { recursive: true, force: true });
	});

	/** Run one write through the gate and return the result. */
	async function runWrite(path: string): Promise<{ isError: boolean; text: string }> {
		const harness = await createHarness({ extensionFactories: [permissionsExtension], tools: [writingTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path, content: "x" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			return { isError: !!result.isError, text: JSON.stringify(result.content) };
		} finally {
			harness.cleanup();
		}
	}

	it("asks before a call that reaches outside the project", async () => {
		const result = await runWrite(join(outsideDir, "note.txt"));

		expect(result.isError).toBe(true);
		expect(result.text).toContain("outside the project");
	});

	it("lets a call through when the directory is allowed", async () => {
		writeConfig({ directories: [outsideDir] });

		const result = await runWrite(join(outsideDir, "note.txt"));

		expect(result.isError).toBe(false);
	});

	it("denies a call outside the project when the file says so", async () => {
		writeConfig({ externalDirectory: "deny" });

		const result = await runWrite(join(outsideDir, "note.txt"));

		expect(result.isError).toBe(true);
		expect(result.text).toContain("Permission denied");
	});

	it("allows every path when the file says so", async () => {
		writeConfig({ externalDirectory: "allow" });

		const result = await runWrite(join(outsideDir, "note.txt"));

		expect(result.isError).toBe(false);
	});

	it("asks before a command that runs in another directory", async () => {
		const harness = await createHarness({ extensionFactories: [permissionsExtension], tools: [shellTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls", cwd: outsideDir }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("outside the project");
		} finally {
			harness.cleanup();
		}
	});
});

describe("locked rules", () => {
	let lockedAgentDir: string;

	beforeAll(() => {
		lockedAgentDir = mkdtempSync(join(tmpdir(), "samantha-locked-agent-"));
		process.env.SAMANTHA_CODING_AGENT_DIR = lockedAgentDir;
	});

	afterEach(() => {
		rmSync(join(lockedAgentDir, "permissions.json"), { force: true });
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(lockedAgentDir, { recursive: true, force: true });
	});

	/** Run one bash command through the gate and return the result. */
	async function runCommand(command: string): Promise<{ isError: boolean; text: string }> {
		const harness = await createHarness({ extensionFactories: [permissionsExtension], tools: [shellTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("run the command");

			const result = getToolResult(harness, "bash");
			return { isError: !!result.isError, text: JSON.stringify(result.content) };
		} finally {
			harness.cleanup();
		}
	}

	it("does not let a broad allow rule hide a locked rule", async () => {
		writeConfig({ rules: [{ tool: "bash", behavior: "allow" }] });

		const result = await runCommand("rm -rf /");

		expect(result.isError).toBe(true);
		expect(result.text).toContain("no interactive UI");
	});

	it("lets a locked rule of the user relax a locked rule of the defaults", async () => {
		writeConfig({ rules: [{ tool: "bash", pattern: "rm -rf /", behavior: "allow", locked: true }] });

		const result = await runCommand("rm -rf /");

		expect(result.isError).toBe(false);
	});

	it("keeps a denial when a rule asks first", async () => {
		writeConfig({ rules: [{ tool: "read", pattern: ".env*", behavior: "deny" }] });

		const readingTool: AgentTool = {
			name: "read",
			label: "Read",
			description: "Reads a file",
			parameters: Type.Object({ path: Type.String() }),
			execute: async () => ({ content: [{ type: "text", text: "secret" }], details: {} }),
		};

		const harness = await createHarness({ extensionFactories: [permissionsExtension], tools: [readingTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: ".env" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the file");

			const result = getToolResult(harness, "read");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("Permission denied");
		} finally {
			harness.cleanup();
		}
	});
});

describe("shadowed rules", () => {
	it("reports a rule that an earlier rule decides", () => {
		const shadowed = findShadowedRules([
			{ tool: "bash", behavior: "allow", origin: "project" },
			{ tool: "bash", pattern: "git push*", behavior: "ask", origin: "builtin" },
		]);

		expect(shadowed).toHaveLength(1);
		expect(shadowed[0].rule.pattern).toBe("git push*");
		expect(shadowed[0].shadowedBy.tool).toBe("bash");
	});

	it("does not report rules that apply to different tools", () => {
		const shadowed = findShadowedRules([
			{ tool: "read", behavior: "allow", origin: "project" },
			{ tool: "bash", pattern: "git push*", behavior: "ask", origin: "builtin" },
		]);

		expect(shadowed).toHaveLength(0);
	});

	it("does not report rules that behave the same", () => {
		const shadowed = findShadowedRules([
			{ tool: "bash", behavior: "ask", origin: "project" },
			{ tool: "bash", pattern: "git push*", behavior: "ask", origin: "builtin" },
		]);

		expect(shadowed).toHaveLength(0);
	});
});
