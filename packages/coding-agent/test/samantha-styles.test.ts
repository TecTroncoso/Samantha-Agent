import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, getCurrentSystemPrompt, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import stylesExtension from "../../../.samantha/extensions/styles/index.ts";
import { createHarness, createTestUiContext, type Harness } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-styles-agent-"));

/** Write a style file in the agent directory. */
function writeStyle(file: string, content: string): void {
	mkdirSync(join(agentDir, "styles"), { recursive: true });
	writeFileSync(join(agentDir, "styles", file), content, "utf-8");
}

/** Write the selection of the agent directory. */
function writeSelection(name: string | undefined): void {
	writeFileSync(join(agentDir, "output-style.json"), JSON.stringify({ style: name ?? null }), "utf-8");
}

/** Run a prompt and return the system prompt the provider received. */
async function runWithStyles(harness: Harness): Promise<string> {
	let requestPrompt = "";
	harness.setResponses([
		(context: TranscriptContext) => {
			requestPrompt = getCurrentSystemPrompt(context.messages);
			return fauxAssistantMessage("done");
		},
	]);
	await harness.session.prompt("hello");
	return requestPrompt;
}

describe("output styles", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("applies the selected style to the system prompt", async () => {
		writeStyle("terse.md", "---\nname: terse\ndescription: Short answers\n---\nAnswer in one line.\n");
		writeSelection("terse");

		const harness = await createHarness({ extensionFactories: [stylesExtension] });
		try {
			const prompt = await runWithStyles(harness);

			expect(prompt).toContain("Answer in one line.");
			expect(prompt).toContain("<output_style>");
		} finally {
			harness.cleanup();
		}
	});

	it("applies no style when none is selected", async () => {
		writeSelection(undefined);

		const harness = await createHarness({ extensionFactories: [stylesExtension] });
		try {
			const prompt = await runWithStyles(harness);

			expect(prompt).not.toContain("<output_style>");
		} finally {
			harness.cleanup();
		}
	});

	it("selects a style with the /style command", async () => {
		writeStyle("teacher.md", "---\nname: teacher\ndescription: Explains everything\n---\nExplain every step.\n");
		writeSelection(undefined);

		const harness = await createHarness({ extensionFactories: [stylesExtension] });
		try {
			const notices: string[] = [];
			harness.session.extensionRunner.setUIContext(
				createTestUiContext({ notify: (message) => notices.push(message) }),
				"tui",
			);
			harness.setResponses([fauxAssistantMessage("done")]);
			await harness.session.prompt("/style teacher");

			expect(notices.join("\n")).toContain("Output style set to teacher");

			const prompt = await runWithStyles(harness);
			expect(prompt).toContain("Explain every step.");
		} finally {
			harness.cleanup();
		}
	});

	it("lists the styles that exist", async () => {
		writeSelection(undefined);

		const harness = await createHarness({ extensionFactories: [stylesExtension] });
		try {
			const notices: string[] = [];
			harness.session.extensionRunner.setUIContext(
				createTestUiContext({ notify: (message) => notices.push(message) }),
				"tui",
			);
			harness.setResponses([fauxAssistantMessage("done")]);
			await harness.session.prompt("/style");

			expect(notices.join("\n")).toContain("teacher");
			expect(notices.join("\n")).toContain("terse");
		} finally {
			harness.cleanup();
		}
	});
});
