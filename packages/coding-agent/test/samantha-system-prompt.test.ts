import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, getCurrentSystemPrompt, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import systemPromptExtension from "../../../.samantha/extensions/system-prompt/index.ts";
import { APP_NAME } from "../src/config.ts";
import { createHarness } from "./suite/harness.ts";

const PROMPT_FILE = `<preamble>
You are Samantha, a test agent.
</preamble>

<system>
# System
- The test system section.
</system>

<using_your_tools>
# Using your tools

{tool_hints}

You can call multiple tools in a single response.
</using_your_tools>

<docs>
Main documentation: {readme}
</docs>
`;

describe("Samantha system prompt", () => {
	let agentDir: string;

	beforeAll(() => {
		agentDir = mkdtempSync(join(tmpdir(), "samantha-prompt-agent-"));
		writeFileSync(join(agentDir, "system-prompt.md"), PROMPT_FILE, "utf-8");
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("replaces the core prompt sections with the ones from the prompt file", async () => {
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

			expect(requestPrompt).toContain("You are Samantha, a test agent.");
			expect(requestPrompt).toContain("The test system section.");
			expect(requestPrompt).toContain("You can call multiple tools in a single response.");
			// The tool hints depend on the tools that are active.
			expect(requestPrompt).toContain("To read files use read instead of cat, head, tail, or sed");
			expect(requestPrompt).not.toContain("To edit files use edit instead of sed or awk");
			// The placeholders are replaced.
			expect(requestPrompt).not.toContain("{tool_hints}");
			expect(requestPrompt).not.toContain("{readme}");
			expect(requestPrompt).toContain("Main documentation: ");
		} finally {
			harness.cleanup();
		}
	});

	it("keeps the core prompt when the prompt file is missing", async () => {
		const emptyDir = mkdtempSync(join(tmpdir(), "samantha-prompt-empty-"));
		process.env.SAMANTHA_CODING_AGENT_DIR = emptyDir;
		try {
			const harness = await createHarness({ extensionFactories: [systemPromptExtension] });
			try {
				let requestPrompt = "";
				harness.setResponses([
					(context: TranscriptContext) => {
						requestPrompt = getCurrentSystemPrompt(context.messages);
						return fauxAssistantMessage("hello");
					},
				]);
				await harness.session.prompt("hello");

				expect(requestPrompt).toContain(`You are a coding assistant running inside ${APP_NAME}`);
				expect(requestPrompt).not.toContain("You are Samantha");
			} finally {
				harness.cleanup();
			}
		} finally {
			process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
			rmSync(emptyDir, { recursive: true, force: true });
		}
	});
});
