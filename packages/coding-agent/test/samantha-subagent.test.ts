import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, getCurrentSystemPrompt, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type AgentConfig,
	discoverAgents,
	resolveModel,
	resolveThinking,
} from "../../../.samantha/extensions/subagent/agents.ts";
import subagentExtension, {
	collectSubagentRuns,
	progressText,
	type SingleResult,
} from "../../../.samantha/extensions/subagent/index.ts";
import type { SessionEntry } from "../src/core/session-manager.ts";
import { createHarness } from "./suite/harness.ts";

/** The agent directory the tests read the agents from. */
const agentDir = mkdtempSync(join(tmpdir(), "samantha-subagent-agent-"));
mkdirSync(join(agentDir, "agents"), { recursive: true });

/** An agent file with the frontmatter the tests need. */
function writeAgent(name: string, frontmatter: string): void {
	writeFileSync(
		join(agentDir, "agents", `${name}.md`),
		`---\nname: ${name}\ndescription: The ${name} agent\n${frontmatter}---\nDo the work.\n`,
		"utf-8",
	);
}

/** An agent configuration built by hand. */
function agent(config: Partial<AgentConfig>): AgentConfig {
	return {
		name: "reviewer",
		description: "Reviews code",
		systemPrompt: "",
		source: "user",
		filePath: "",
		...config,
	};
}

describe("subagent configuration", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("reads the model and the thinking level of an agent file", () => {
		writeAgent("reviewer", "model: sonnet\nthinking: high\n");

		const { agents } = discoverAgents(process.cwd(), "user");
		const reviewer = agents.find((candidate) => candidate.name === "reviewer");

		expect(reviewer?.model).toBe("sonnet");
		expect(reviewer?.thinking).toBe("high");
	});

	it("ignores an unknown thinking level", () => {
		writeAgent("noisy", "model: sonnet\nthinking: loud\n");

		const { agents } = discoverAgents(process.cwd(), "user");
		const noisy = agents.find((candidate) => candidate.name === "noisy");

		expect(noisy?.thinking).toBeUndefined();
	});

	it("runs the agent on the model of its file", () => {
		expect(resolveModel(agent({ model: "sonnet" }), "parent/model")).toBe("sonnet");
	});

	it("inherits the model of the parent session", () => {
		expect(resolveModel(agent({ model: "inherit" }), "parent/model")).toBe("parent/model");
		expect(resolveModel(agent({}), "parent/model")).toBe("parent/model");
	});

	it("inherits the thinking level of the parent session", () => {
		expect(resolveThinking(agent({}), "medium")).toBe("medium");
		expect(resolveThinking(agent({ model: "sonnet" }), "medium")).toBe("medium");
	});

	it("uses the thinking level of the agent file", () => {
		expect(resolveThinking(agent({ thinking: "high" }), "medium")).toBe("high");
	});
});

describe("subagent runs", () => {
	/** The assistant message a finished subagent leaves behind. */
	const finalMessage: Message = {
		role: "assistant",
		content: [{ type: "text", text: "All good" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			totalTokens: 15,
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};

	/** The result of one subagent run. */
	const result: SingleResult = {
		agent: "reviewer",
		agentSource: "user",
		task: "review the change",
		status: "completed",
		exitCode: 0,
		messages: [finalMessage],
		stderr: "",
		usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 15, turns: 1 },
		model: "anthropic/claude-sonnet-4-5",
	};

	it("collects the runs of a session", () => {
		const entry = {
			type: "message",
			id: "entry-1",
			parentId: null,
			timestamp: new Date().toISOString(),
			message: {
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "subagent",
				content: [{ type: "text", text: "All good" }],
				details: { mode: "single", isError: false, results: [result] },
				isError: false,
				timestamp: Date.now(),
			},
		} as unknown as SessionEntry;

		const runs = collectSubagentRuns([entry]);

		expect(runs).toHaveLength(1);
		expect(runs[0].agent).toBe("reviewer");
		expect(runs[0].status).toBe("completed");
		expect(runs[0].model).toBe("anthropic/claude-sonnet-4-5");
		expect(runs[0].summary).toBe("All good");
	});

	it("ignores the results of other tools", () => {
		const entry = {
			type: "message",
			id: "entry-1",
			parentId: null,
			timestamp: new Date().toISOString(),
			message: {
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "read",
				content: [{ type: "text", text: "hello" }],
				isError: false,
				timestamp: Date.now(),
			},
		} as unknown as SessionEntry;

		expect(collectSubagentRuns([entry])).toHaveLength(0);
	});

	it("shows the last actions of a running subagent", () => {
		const running: SingleResult = {
			...result,
			status: "running",
			messages: [
				{
					role: "assistant",
					content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/app.ts" } }],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-sonnet-4-5",
					usage: {
						input: 10,
						output: 5,
						cacheRead: 0,
						cacheWrite: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						totalTokens: 15,
					},
					stopReason: "toolUse",
					timestamp: Date.now(),
				},
			],
		};

		expect(progressText(running)).toContain("→ read: src/app.ts");
	});
});

describe("the delegation contract", () => {
	beforeAll(() => {
		mkdirSync(join(agentDir, "agents"), { recursive: true });
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
		writeAgent("reviewer", "model: sonnet\n");
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
	});

	/** Run a prompt and return the system prompt the provider received. */
	async function promptText(): Promise<string> {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		try {
			let requestPrompt = "";
			harness.setResponses([
				(context: TranscriptContext) => {
					requestPrompt = getCurrentSystemPrompt(context.messages);
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt("hello");
			return requestPrompt;
		} finally {
			harness.cleanup();
		}
	}

	it("reads the delegation card from the assets of the agent directory", async () => {
		mkdirSync(join(agentDir, "assets"), { recursive: true });
		writeFileSync(
			join(agentDir, "assets", "orchestrator-delegation.md"),
			"# Orchestrator — Delegation Card\n\n- Spot check and seam check after parallel work.\n",
			"utf-8",
		);

		const prompt = await promptText();

		expect(prompt).toContain("Orchestrator — Delegation Card");
		expect(prompt).toContain("Spot check and seam check");
	});

	it("falls back to the inline discipline when the asset is missing", async () => {
		rmSync(join(agentDir, "assets", "orchestrator-delegation.md"), { force: true });

		const prompt = await promptText();

		expect(prompt).toContain("Delegation discipline:");
		expect(prompt).toContain("Never delegate to save your own effort");
		expect(prompt).toContain("run one full-suite check yourself");
	});
});
