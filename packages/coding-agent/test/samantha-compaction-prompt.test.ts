import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Model, TranscriptContext } from "@earendil-works/pi-ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateSummary } from "../src/core/compaction/index.ts";

const { completeSimpleMock } = vi.hoisted(() => ({
	completeSimpleMock: vi.fn(),
}));

vi.mock("@earendil-works/pi-ai/compat", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai/compat")>();
	return {
		...actual,
		completeSimple: completeSimpleMock,
	};
});

function createModel(): Model<"anthropic-messages"> {
	return {
		id: "summary-model",
		name: "Summary Model",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000,
		maxTokens: 8192,
	};
}

const summaryResponse: AssistantMessage = {
	role: "assistant",
	content: [{ type: "text", text: "## Goal\nTest summary" }],
	api: "anthropic-messages",
	provider: "anthropic",
	model: "summary-model",
	usage: {
		input: 10,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 20,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: Date.now(),
};

const messages: AgentMessage[] = [{ role: "user", content: "Summarize this.", timestamp: Date.now() }];

/** The prompt the summarization request was sent with. */
function sentPrompt(): string {
	const context = completeSimpleMock.mock.calls[0][1] as TranscriptContext;
	const message = context.messages[context.messages.length - 1];
	if (typeof message.content === "string") return message.content;
	return message.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

describe("compaction prompt", () => {
	beforeEach(() => {
		completeSimpleMock.mockReset();
		completeSimpleMock.mockResolvedValue(summaryResponse);
	});

	it("asks for the files the next agent needs to open", async () => {
		await generateSummary(messages, createModel(), undefined, "test-key");

		const prompt = sentPrompt();
		expect(prompt).toContain("## Relevant Files");
		expect(prompt).toContain("At most 15");
	});

	it("keeps only the requests that still need work", async () => {
		await generateSummary(messages, createModel(), undefined, "test-key");

		const prompt = sentPrompt();
		expect(prompt).toContain("Carry forward only the requests that are still unanswered");
		expect(prompt).toContain("Do not repeat requests that newer messages already answered");
	});

	it("preserves the state of the work in the repository", async () => {
		await generateSummary(messages, createModel(), undefined, "test-key");

		const prompt = sentPrompt();
		expect(prompt).toContain("whether the changes are uncommitted, committed, pushed");
	});

	it("does not repeat the instruction files or the compaction itself", async () => {
		await generateSummary(messages, createModel(), undefined, "test-key");

		const prompt = sentPrompt();
		expect(prompt).toContain("Do not repeat repository conventions or instruction files such as AGENTS.md");
		expect(prompt).toContain("Do not mention this summary or that the conversation was compacted");
	});

	it("updates the relevant files when a summary already exists", async () => {
		await generateSummary(
			messages,
			createModel(),
			undefined,
			"test-key",
			undefined,
			undefined,
			undefined,
			"old summary",
		);

		const prompt = sentPrompt();
		expect(prompt).toContain("Update the existing structured summary");
		expect(prompt).toContain('UPDATE "Relevant Files"');
		expect(prompt).toContain("DROP the requests that the new messages answered or resolved");
	});
});
