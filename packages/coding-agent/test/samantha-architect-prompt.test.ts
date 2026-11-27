import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, getCurrentSystemPrompt, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import systemPromptExtension from "../../../.samantha/extensions/system-prompt/index.ts";
import { createHarness } from "./suite/harness.ts";

const portableConfigDir = fileURLToPath(new URL("../../../.samantha", import.meta.url));

describe("the architect persona in the real system prompt", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = portableConfigDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
	});

	it("keeps the architect, the language boundary, the response discipline and the skill loading active", async () => {
		const harness = await createHarness({ extensionFactories: [systemPromptExtension] });
		try {
			let requestPrompt = "";
			harness.setResponses([
				(context: TranscriptContext) => {
					requestPrompt = getCurrentSystemPrompt(context.messages);
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt("hello");

			expect(requestPrompt).toContain("senior architect with 15+ years of experience");
			expect(requestPrompt).toContain("Technical artifacts default to English");
			expect(requestPrompt).toContain("Ask at most one question at a time");
			expect(requestPrompt).toContain("Never agree with a user claim without verification");
			expect(requestPrompt).toContain("Before every response, check whether the request matches a skill");
		} finally {
			harness.cleanup();
		}
	});
});
