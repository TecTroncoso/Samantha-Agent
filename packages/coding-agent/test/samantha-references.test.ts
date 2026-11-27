import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import permissionsExtension from "../../../.samantha/extensions/permissions/index.ts";
import referencesExtension from "../../../.samantha/extensions/references/index.ts";
import { createHarness, getToolResult } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-references-agent-"));
const outsideDir = mkdtempSync(join(tmpdir(), "samantha-reference-outside-"));

/** Write the references of the agent directory. */
function writeReferences(references: unknown): void {
	writeFileSync(join(agentDir, "references.json"), JSON.stringify({ references }), "utf-8");
}

/** A tool that reads a file, so the gate sees the path. */
const readingTool: AgentTool = {
	name: "read",
	label: "Read",
	description: "Reads a file",
	parameters: Type.Object({ path: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "the content" }], details: {} }),
};

/** A tool that writes a file, so the gate sees the path. */
const writingTool: AgentTool = {
	name: "write",
	label: "Write",
	description: "Writes a file",
	parameters: Type.Object({ path: Type.String(), content: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "wrote" }], details: {} }),
};

/** Run one tool call through the permission gate and return whether it was blocked. */
async function runThroughGate(tool: AgentTool, args: JsonObject): Promise<{ isError: boolean; text: string }> {
	const harness = await createHarness({ extensionFactories: [permissionsExtension], tools: [tool] });
	try {
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall(tool.name, args), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");

		const result = getToolResult(harness, tool.name);
		return { isError: !!result.isError, text: JSON.stringify(result.content) };
	} finally {
		harness.cleanup();
	}
}

describe("external references", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
		rmSync(outsideDir, { recursive: true, force: true });
	});

	it("lists the references in the system prompt", async () => {
		writeReferences([{ name: "pi", path: outsideDir, description: "The original Pi source" }]);

		const harness = await createHarness({ extensionFactories: [referencesExtension] });
		try {
			let requestPrompt = "";
			harness.setResponses([
				(context: TranscriptContext) => {
					requestPrompt = getCurrentSystemPrompt(context.messages);
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt("hello");

			expect(requestPrompt).toContain("External references you may consult");
			expect(requestPrompt).toContain(`pi: ${outsideDir}`);
		} finally {
			harness.cleanup();
		}
	});

	it("skips a directory that does not exist", async () => {
		writeReferences([{ name: "missing", path: join(outsideDir, "does-not-exist") }]);

		const harness = await createHarness({ extensionFactories: [referencesExtension] });
		try {
			let requestPrompt = "";
			harness.setResponses([
				(context: TranscriptContext) => {
					requestPrompt = getCurrentSystemPrompt(context.messages);
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt("hello");

			expect(requestPrompt).not.toContain("External references you may consult");
		} finally {
			harness.cleanup();
		}
	});

	it("lets the read-only tools into a reference without asking", async () => {
		writeReferences([{ name: "pi", path: outsideDir }]);

		const result = await runThroughGate(readingTool, { path: join(outsideDir, "file.txt") });

		expect(result.isError).toBe(false);
	});

	it("still asks before writing into a reference", async () => {
		writeReferences([{ name: "pi", path: outsideDir }]);

		const result = await runThroughGate(writingTool, { path: join(outsideDir, "file.txt"), content: "x" });

		expect(result.isError).toBe(true);
		expect(result.text).toContain("outside the project");
	});
});
