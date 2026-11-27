import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import hooksExtension from "../../../.samantha/extensions/hooks/index.ts";
import { createHarness, getMessageText, getToolResult, getUserTexts } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-hooks-agent-"));

const bashTool: AgentTool = {
	name: "bash",
	label: "Bash",
	description: "Runs a shell command",
	parameters: Type.Object({ command: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "ran" }], details: {} }),
};

/** Write a script that prints one JSON decision and return the command that runs it. */
function writeHookScript(name: string, body: string): string {
	const path = join(agentDir, `${name}.mjs`);
	writeFileSync(path, body, "utf-8");
	return `node "${path.replace(/\\/g, "/")}"`;
}

/** Write the hooks of the agent directory. */
function writeHooks(hooks: Record<string, unknown>): void {
	writeFileSync(join(agentDir, "hooks.json"), JSON.stringify({ hooks }), "utf-8");
}

/** Wait until a check passes, or fail after the timeout. */
async function waitFor(check: () => boolean, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out waiting for the hook");
}

describe("user hooks", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(join(agentDir, "hooks.json"), { force: true });
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("blocks a tool call that a PreToolUse hook denies", async () => {
		const command = writeHookScript(
			"deny",
			`import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(process.env.SAMANTHA_HOOK_INPUT, "utf8"));
console.log(JSON.stringify({ decision: "deny", reason: "no " + input.tool_name + " here" }));
`,
		);
		writeHooks({ PreToolUse: [{ matcher: "bash", command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf build" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("clean the build");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("no bash here");
		} finally {
			harness.cleanup();
		}
	});

	it("leaves the calls of other tools alone", async () => {
		const command = writeHookScript(
			"deny-other",
			`console.log(JSON.stringify({ decision: "deny", reason: "not this tool" }));
`,
		);
		writeHooks({ PreToolUse: [{ matcher: "write", command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBeFalsy();
		} finally {
			harness.cleanup();
		}
	});

	it("blocks the call and explains itself when the hook exits with code 2", async () => {
		const command = writeHookScript(
			"exit-two",
			`process.stderr.write("the hook said no");
process.exit(2);
`,
		);
		writeHooks({ PreToolUse: [{ command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("the hook said no");
		} finally {
			harness.cleanup();
		}
	});

	it("lets the call through when the hook returns something that is not JSON", async () => {
		const command = writeHookScript(
			"broken",
			`console.log("this is not JSON");
`,
		);
		writeHooks({ PreToolUse: [{ command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBeFalsy();
		} finally {
			harness.cleanup();
		}
	});

	it("gives the tool result the context a PostToolUse hook leaves", async () => {
		const command = writeHookScript(
			"after",
			`console.log(JSON.stringify({ additionalContext: "the lint is not run yet" }));
`,
		);
		writeHooks({ PostToolUse: [{ matcher: "bash", command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(JSON.stringify(result.content)).toContain("the lint is not run yet");
		} finally {
			harness.cleanup();
		}
	});

	it("gives the prompt the context a UserPromptSubmit hook leaves", async () => {
		const command = writeHookScript(
			"prompt",
			`console.log(JSON.stringify({ additionalContext: "the branch is feature/one" }));
`,
		);
		writeHooks({ UserPromptSubmit: [{ command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([fauxAssistantMessage("done")]);
			await harness.session.prompt("what is the state of the work?");

			expect(getUserTexts(harness).join("\n")).toContain("the branch is feature/one");
		} finally {
			harness.cleanup();
		}
	});

	it("ignores the hooks of a project that is not trusted", async () => {
		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			writeProjectHooks(harness.tempDir);
			harness.settingsManager.setProjectTrusted(false);
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBeFalsy();
		} finally {
			harness.cleanup();
		}
	});

	it("runs the hooks of a trusted project", async () => {
		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			writeProjectHooks(harness.tempDir);
			// The command reloads the hooks from disk, the same way a user does after editing them.
			harness.setResponses([fauxAssistantMessage("should not run")]);
			await harness.session.prompt("/hooks");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the files");

			const result = getToolResult(harness, "bash");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("the project hook denied it");
		} finally {
			harness.cleanup();
		}
	});
});

/** A tool that stands in for the subagent tool. */
const subagentTool: AgentTool = {
	name: "subagent",
	label: "Subagent",
	description: "Delegates a task",
	parameters: Type.Object({ task: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "the subagent is done" }], details: {} }),
};

/** A tool that stands in for the todo tool. */
const todoTool: AgentTool = {
	name: "todo",
	label: "Todo",
	description: "Writes the todo list",
	parameters: Type.Object({ todos: Type.Array(Type.String()) }),
	execute: async () => ({ content: [{ type: "text", text: "the list is written" }], details: {} }),
};

describe("the other hook events", () => {
	beforeAll(() => {
		mkdirSync(agentDir, { recursive: true });
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(join(agentDir, "hooks.json"), { force: true });
		rmSync(join(agentDir, "marker.txt"), { force: true });
	});

	it("gives the subagent result the context a SubagentStop hook leaves", async () => {
		const command = writeHookScript(
			"subagent-stop",
			`console.log(JSON.stringify({ additionalContext: "the subagent left a note" }));
`,
		);
		writeHooks({ SubagentStop: [{ command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [subagentTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("subagent", { task: "look around" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("delegate");

			const result = getToolResult(harness, "subagent");
			expect(JSON.stringify(result.content)).toContain("the subagent left a note");
		} finally {
			harness.cleanup();
		}
	});

	it("gives the task result the context a TaskCreated hook leaves", async () => {
		const command = writeHookScript(
			"task-created",
			`console.log(JSON.stringify({ additionalContext: "the list changed" }));
`,
		);
		writeHooks({ TaskCreated: [{ command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [todoTool] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("todo", { todos: ["one"] }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("track the work");

			const result = getToolResult(harness, "todo");
			expect(JSON.stringify(result.content)).toContain("the list changed");
		} finally {
			harness.cleanup();
		}
	});

	it("gives the model the context a PreCompact hook leaves", async () => {
		const command = writeHookScript(
			"pre-compact",
			`console.log(JSON.stringify({ additionalContext: "keep the API contract" }));
`,
		);
		writeHooks({ PreCompact: [{ command }] });

		const harness = await createHarness({
			extensionFactories: [hooksExtension],
			tools: [bashTool],
			// A small window leaves something for the compaction to summarize.
			settings: { compaction: { keepRecentTokens: 0 } },
		});
		try {
			harness.setResponses([fauxAssistantMessage("the first answer")]);
			await harness.session.prompt("hello");

			harness.setResponses([fauxAssistantMessage("the summary")]);
			await harness.session.compact();

			const texts = harness.session.messages
				.filter((message) => message.role === "custom" && message.customType === "samantha-hook-context")
				.map((message) => getMessageText(message));
			expect(texts.join("\n")).toContain("keep the API contract");
		} finally {
			harness.cleanup();
		}
	});

	it("cancels the compaction when a PreCompact hook denies it", async () => {
		const command = writeHookScript(
			"stop-compact",
			`console.log(JSON.stringify({ decision: "deny", reason: "not yet" }));
`,
		);
		writeHooks({ PreCompact: [{ command }] });

		const harness = await createHarness({
			extensionFactories: [hooksExtension],
			tools: [bashTool],
			settings: { compaction: { keepRecentTokens: 0 } },
		});
		try {
			harness.setResponses([fauxAssistantMessage("the first answer")]);
			await harness.session.prompt("hello");

			await expect(harness.session.compact()).rejects.toThrow("Compaction cancelled");
		} finally {
			harness.cleanup();
		}
	});

	it("runs a SessionEnd hook when the session ends", async () => {
		const marker = join(agentDir, "marker.txt").replace(/\\/g, "/");
		const command = writeHookScript(
			"session-end",
			`import { writeFileSync } from "node:fs";
writeFileSync("${marker}", "the session ended", "utf-8");
`,
		);
		writeHooks({ SessionEnd: [{ command }] });

		const harness = await createHarness({ extensionFactories: [hooksExtension], tools: [bashTool] });
		try {
			harness.setResponses([fauxAssistantMessage("done")]);
			await harness.session.prompt("hello");
			// Reloading the session shuts the old one down, which is what the hook watches.
			await harness.session.reload();

			expect(readFileSync(join(agentDir, "marker.txt"), "utf-8")).toBe("the session ended");
		} finally {
			harness.cleanup();
		}
	});

	it("runs a Notification hook when another extension asks for the user", async () => {
		const marker = join(agentDir, "marker.txt").replace(/\\/g, "/");
		const command = writeHookScript(
			"notification",
			`import { writeFileSync } from "node:fs";
writeFileSync("${marker}", "the agent needs you", "utf-8");
`,
		);
		writeHooks({ Notification: [{ command }] });

		const emitter = (pi: ExtensionAPI): void => {
			pi.on("before_agent_start", async () => {
				pi.events.emit("samantha:notification", { kind: "permission", message: "the agent needs you" });
			});
		};
		const harness = await createHarness({ extensionFactories: [hooksExtension, emitter], tools: [bashTool] });
		try {
			harness.setResponses([fauxAssistantMessage("done")]);
			await harness.session.prompt("hello");
			// The hook runs in its own process, so wait for it to write the marker.
			await waitFor(() => existsSync(join(agentDir, "marker.txt")));
			// Windows keeps the working directory of the hook locked until its process handle closes.
			await new Promise((resolve) => setTimeout(resolve, 500));

			expect(readFileSync(join(agentDir, "marker.txt"), "utf-8")).toBe("the agent needs you");
		} finally {
			harness.cleanup();
		}
	});
});

/** Write a hooks file in the project of a session. */
function writeProjectHooks(projectDir: string): void {
	const directory = join(projectDir, ".samantha");
	mkdirSync(directory, { recursive: true });
	const script = join(directory, "deny.mjs");
	writeFileSync(
		script,
		`console.log(JSON.stringify({ decision: "deny", reason: "the project hook denied it" }));
`,
		"utf-8",
	);
	writeFileSync(
		join(directory, "hooks.json"),
		JSON.stringify({ hooks: { PreToolUse: [{ command: `node "${script.replace(/\\/g, "/")}"` }] } }),
		"utf-8",
	);
}
