import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import memoryExtension from "../../../.samantha/extensions/memory.ts";
import microcompactExtension, { pruneToolResults } from "../../../.samantha/extensions/microcompact.ts";
import planModeExtension from "../../../.samantha/extensions/plan-mode/index.ts";
import subagentExtension from "../../../.samantha/extensions/subagent/index.ts";
import systemPromptExtension from "../../../.samantha/extensions/system-prompt/index.ts";
import todoExtension from "../../../.samantha/extensions/todo.ts";
import webFetchExtension from "../../../.samantha/extensions/web-fetch.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createHarness, getToolResult } from "./suite/harness.ts";

const portableConfigDir = fileURLToPath(new URL("../../../.samantha", import.meta.url));
const launcherPath = fileURLToPath(new URL("../../../Samantha.cmd", import.meta.url));
const hasPortableConfig = existsSync(join(portableConfigDir, "agents"));

/** A tool result with the given amount of text output. */
function toolResult(id: string, size: number): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName: "read",
		content: [{ type: "text", text: "x".repeat(size) }],
		isError: false,
		timestamp: 0,
	};
}

let agentDir: string;

describe.skipIf(!hasPortableConfig)("Samantha portable config", () => {
	beforeAll(() => {
		agentDir = mkdtempSync(join(tmpdir(), "samantha-portable-agent-"));
		cpSync(join(portableConfigDir, "agents"), join(agentDir, "agents"), { recursive: true });
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("injects memory, subagent discovery, and todo guidelines into a real run", async () => {
		const harness = await createHarness({
			extensionFactories: [memoryExtension, subagentExtension, todoExtension],
			initialActiveToolNames: ["read", "bash", "edit", "write", "grep", "find", "ls"],
		});
		try {
			let requestPrompt = "";
			harness.setResponses([
				(context: TranscriptContext) => {
					requestPrompt = getCurrentSystemPrompt(context.messages);
					return fauxAssistantMessage("hello");
				},
			]);
			await harness.session.prompt("hello");

			expect(harness.session.getActiveToolNames()).toEqual(
				expect.arrayContaining(["bash", "edit", "find", "grep", "ls", "read", "subagent", "todo", "write"]),
			);
			expect(requestPrompt).toContain("<memory>");
			expect(requestPrompt).toContain("Memory index");
			expect(requestPrompt).toContain("<subagents>");
			expect(requestPrompt).toContain("verification:");
			expect(requestPrompt).toContain("general-purpose:");
			expect(requestPrompt).toContain("Use todo for tasks with three or more distinct steps");
		} finally {
			harness.cleanup();
		}
	});

	it("stores and restores the todo list from tool results", async () => {
		const harness = await createHarness({
			extensionFactories: [todoExtension],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("todo", {
						todos: [
							{ content: "Write code", activeForm: "Writing code", status: "in_progress" },
							{ content: "Run tests", activeForm: "Running tests", status: "pending" },
						],
					}),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("do the work");

			const result = getToolResult(harness, "todo");
			expect(JSON.stringify(result.details)).toContain("Writing code");
			expect(JSON.stringify(result.content)).toContain("[~] Write code");
		} finally {
			harness.cleanup();
		}
	});

	it("switches to read-only tools in plan mode and restores them afterwards", async () => {
		const harness = await createHarness({
			extensionFactories: [planModeExtension, todoExtension],
			initialActiveToolNames: ["read", "bash", "edit", "write", "grep", "find", "ls"],
		});
		try {
			harness.setResponses([fauxAssistantMessage("Plan:\n1. Change the thing")]);
			await harness.session.prompt("/plan-mode");

			expect(harness.session.getActiveToolNames()).not.toContain("edit");
			expect(harness.session.getActiveToolNames()).not.toContain("write");
			expect(harness.session.getActiveToolNames()).toContain("read");
		} finally {
			harness.cleanup();
		}
	});

	it("dispatches the portable slash commands", async () => {
		const harness = await createHarness({
			extensionFactories: [memoryExtension, todoExtension, planModeExtension],
		});
		try {
			harness.setResponses([fauxAssistantMessage("ok"), fauxAssistantMessage("ok"), fauxAssistantMessage("ok")]);
			await harness.session.prompt("/todos");
			await harness.session.prompt("/memory");
			await harness.session.prompt("/plan-execute");

			// Commands are handled by the extensions, so no model turn runs.
			expect(harness.getPendingResponseCount()).toBe(3);
			expect(harness.session.messages.some((message) => message.role === "assistant")).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("prunes the oldest tool results until the remaining output fits the budget", () => {
		// 120k characters of output against a 50k budget: the two oldest results go, the last stays.
		const messages = [toolResult("1", 40_000), toolResult("2", 40_000), toolResult("3", 40_000)];

		const pruned = pruneToolResults(messages, 50_000, 1);

		expect(pruned).not.toBe(messages);
		expect(JSON.stringify(pruned[0])).toContain("output removed to save context");
		expect(JSON.stringify(pruned[1])).toContain("output removed to save context");
		expect(JSON.stringify(pruned[2])).toContain("x".repeat(10));
	});

	it("stops pruning as soon as the budget is met", () => {
		// 80.1k against a 50k budget: pruning the oldest result is enough, the second stays readable.
		const messages = [toolResult("1", 40_000), toolResult("2", 40_000), toolResult("3", 100)];

		const pruned = pruneToolResults(messages, 50_000, 1);

		expect(JSON.stringify(pruned[0])).toContain("output removed to save context");
		expect(JSON.stringify(pruned[1])).toContain("x".repeat(10));
		expect(JSON.stringify(pruned[2])).toContain("x".repeat(10));
	});

	it("keeps the transcript untouched when tool results are small", () => {
		const messages = [toolResult("1", 5)];

		expect(pruneToolResults(messages, 50_000, 1)).toBe(messages);
	});

	it("prunes the request without touching the stored transcript", async () => {
		const bigTool: AgentTool = {
			name: "big_output",
			label: "Big output",
			description: "Returns a lot of text",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "x".repeat(20_000) }], details: {} }),
		};
		const harness = await createHarness({
			extensionFactories: [microcompactExtension],
			tools: [bigTool],
		});
		try {
			let request = "";
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("big_output", {}), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("big_output", {}), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("big_output", {}), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("big_output", {}), { stopReason: "toolUse" }),
				(context: TranscriptContext) => {
					request = JSON.stringify(context.messages);
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt("run four big tools");

			// The request carries a placeholder for the oldest result, the transcript keeps the output.
			expect(request).toContain("output removed to save context");
			const stored = harness.session.messages.filter((message) => message.role === "toolResult");
			expect(stored.length).toBe(4);
			expect(JSON.stringify(stored[0])).not.toContain("output removed to save context");
		} finally {
			harness.cleanup();
		}
	});

	it("refuses to fetch private and local addresses", async () => {
		const harness = await createHarness({
			extensionFactories: [webFetchExtension],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("web_fetch", { url: "http://127.0.0.1:8080/" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("web_fetch", { url: "http://localhost:8080/" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("web_fetch", { url: "file:///etc/passwd" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("fetch");

			const results = harness.session.messages.filter(
				(message): message is ToolResultMessage =>
					message.role === "toolResult" && message.toolName === "web_fetch",
			);
			expect(results.length).toBe(3);
			const texts = results.map((result) => JSON.stringify(result.content));
			expect(texts[0]).toContain("Refusing to fetch");
			expect(texts[1]).toContain("Refusing to fetch");
			expect(texts[2]).toContain("only http and https URLs are supported");
		} finally {
			harness.cleanup();
		}
	});

	it("activates the patch tool with the shipped settings", () => {
		const manager = SettingsManager.create(portableConfigDir, portableConfigDir);

		expect(manager.getDefaultTools()).toEqual(["read", "bash", "edit", "write", "grep", "find", "ls", "patch"]);
	});

	it("applies the system prompt that ships with Samantha", async () => {
		const previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;
		// The extension reads the prompt file from the agent directory.
		process.env.SAMANTHA_CODING_AGENT_DIR = portableConfigDir;
		try {
			const harness = await createHarness({
				extensionFactories: [systemPromptExtension],
				initialActiveToolNames: ["read", "bash"],
			});
			try {
				let requestPrompt = "";
				harness.setResponses([
					(context: TranscriptContext) => {
						requestPrompt = getCurrentSystemPrompt(context.messages);
						return fauxAssistantMessage("hello");
					},
				]);
				await harness.session.prompt("hello");

				expect(requestPrompt).toContain("You are Samantha, an interactive coding agent");
				expect(requestPrompt).toContain("# Doing tasks");
				expect(requestPrompt).toContain("# Following conventions");
				expect(requestPrompt).toContain("# Executing actions with care");
				expect(requestPrompt).toContain("# Proactiveness");
				expect(requestPrompt).toContain("Samantha documentation");
				// The rules that only exist in the port: the security boundary, the tool result
				// pruning warning, and the check of the lint and typecheck commands.
				expect(requestPrompt).toContain("Assist with authorized security testing");
				expect(requestPrompt).toContain("Older tool results are pruned from the request");
				expect(requestPrompt).toContain("Run the project's lint and typecheck commands too");
				// Every placeholder of the prompt file is filled.
				expect(requestPrompt).not.toContain("{tool_hints}");
				expect(requestPrompt).not.toContain("{readme}");
				expect(requestPrompt).not.toContain("{docs}");
				expect(requestPrompt).not.toContain("{examples}");
			} finally {
				harness.cleanup();
			}
		} finally {
			process.env.SAMANTHA_CODING_AGENT_DIR = previousAgentDir;
		}
	});

	it("loads only Samantha's skills when skill discovery is off", async () => {
		const loader = new DefaultResourceLoader({
			cwd: portableConfigDir,
			agentDir,
			noSkills: true,
			additionalExtensionPaths: [portableConfigDir],
			additionalSkillPaths: [join(portableConfigDir, "skills")],
		});
		await loader.reload();

		const { skills, diagnostics } = loader.getSkills();
		expect(diagnostics).toEqual([]);
		expect(skills.map((skill) => skill.name).sort()).toEqual([
			"branch-pr",
			"cognitive-doc-design",
			"comment-writer",
			"debug",
			"hyperframes",
			"hyperframes-cli",
			"hyperframes-registry",
			"issue-creation",
			"media-use",
			"reverse-any-video",
			"security-audit",
			"security-review",
			"skillify",
			"style-sampling",
			"update-config",
			"work-unit-commits",
		]);
		// The skills that live in the user's global directory must not leak in.
		expect(skills.map((skill) => skill.name)).not.toContain("figma");
	});

	it("loads one portable extension copy when the project contains another", async () => {
		const root = mkdtempSync(join(tmpdir(), "samantha-portable-extensions-"));
		const portable = join(root, "portable");
		const project = join(root, "project");
		const portableExtension = join(portable, "extensions", "shared.ts");
		const projectExtension = join(project, ".samantha", "extensions", "shared.ts");
		try {
			mkdirSync(join(portable, "extensions"), { recursive: true });
			mkdirSync(join(project, ".samantha", "extensions"), { recursive: true });
			writeFileSync(portableExtension, "export default function() {}", "utf-8");
			writeFileSync(projectExtension, "export default function() {}", "utf-8");

			const loader = new DefaultResourceLoader({
				cwd: project,
				agentDir: portable,
				noExtensions: true,
				additionalExtensionPaths: [portable],
			});
			await loader.reload();

			const extensions = loader.getExtensions().extensions;
			expect(extensions.map((extension) => extension.path)).toEqual([portableExtension]);
			expect(loader.getExtensions().errors).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("starts the launcher with isolated skills, extensions, and built-ins", () => {
		const launcher = readFileSync(launcherPath, "utf-8");

		expect(launcher).toContain("--no-skills");
		expect(launcher).toContain("--skill");
		expect(launcher).toContain("SAMANTHA_CODING_AGENT_DIR%\\skills");
		expect(launcher).toContain("--no-extensions");
		expect(launcher).toContain("--extension");
		expect(launcher).toContain('SAMANTHA_CODING_AGENT_DIR%"');
		expect(launcher).toContain("builtin:llama.cpp");
		expect(launcher).toContain("builtin:codemode");
		expect(launcher).toContain("builtin:tool-search");
		expect(launcher).toContain("builtin:mcp");
	});
});
