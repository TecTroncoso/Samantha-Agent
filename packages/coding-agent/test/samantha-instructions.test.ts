import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import instructionsExtension from "../../../.samantha/extensions/instructions/index.ts";
import { createHarness, getMessageText } from "./suite/harness.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

const MESSAGE_TYPE = "samantha-instruction-rules";

/** The agent directory the extension reads the global instructions from. */
const agentDir = mkdtempSync(join(tmpdir(), "samantha-instructions-agent-"));

/** The rules that arrived as messages. */
function ruleMessages(messages: { role?: string; customType?: string }[]): string[] {
	return messages
		.filter((message) => message.role === "custom" && message.customType === MESSAGE_TYPE)
		.map((message) => getMessageText(message));
}

/** Wait until a check passes, or fail after the timeout. */
async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out waiting for the rules");
}

/** A tool call the model makes in the middle of a run. */
interface ToolCall {
	name: string;
	args: JsonObject;
}

/**
 * Run a prompt in a project that holds the given files.
 *
 * The files are written in the working directory of the session, which is where the extension
 * looks for the instructions.
 */
async function runWithFiles(
	files: Record<string, string>,
	toolCalls: ToolCall[] = [],
	contextFiles: Array<{ path: string; content: string }> = [],
) {
	const extensionsResult = await createTestExtensionsResult([instructionsExtension]);
	const loader = createTestResourceLoader({ extensionsResult });
	loader.getAgentsFiles = () => ({ agentsFiles: contextFiles });
	const harness = await createHarness({ resourceLoader: loader });
	try {
		for (const [path, content] of Object.entries(files)) {
			const fullPath = join(harness.tempDir, path);
			mkdirSync(join(fullPath, ".."), { recursive: true });
			writeFileSync(fullPath, content, "utf-8");
		}

		let requestPrompt = "";
		const capture = (context: TranscriptContext) => {
			requestPrompt = getCurrentSystemPrompt(context.messages);
		};
		const responses = toolCalls.flatMap((call) => [
			(context: TranscriptContext) => {
				capture(context);
				return fauxAssistantMessage(fauxToolCall(call.name, call.args), { stopReason: "toolUse" });
			},
			fauxAssistantMessage("done"),
		]);
		if (toolCalls.length === 0) {
			responses.unshift((context: TranscriptContext) => {
				capture(context);
				return fauxAssistantMessage("done");
			});
		}
		harness.setResponses(responses);
		await harness.session.prompt("go");

		return { requestPrompt, messages: harness.session.messages };
	} finally {
		harness.cleanup();
	}
}

describe("instruction files", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("puts the personal file of the project in the system prompt", async () => {
		const { requestPrompt } = await runWithFiles({ "CLAUDE.local.md": "Prefer named exports.\n" });

		expect(requestPrompt).toContain("Prefer named exports.");
	});

	it("puts a rule without paths in the system prompt", async () => {
		const { requestPrompt } = await runWithFiles({
			".samantha/rules/style.md": "Use tabs, not spaces.\n",
		});

		expect(requestPrompt).toContain("Use tabs, not spaces.");
	});

	it("expands the files an instruction file includes", async () => {
		const { requestPrompt } = await runWithFiles({
			"docs/style.md": "The included rule.\n",
			"AGENTS.local.md": "See @docs/style.md for the style.\n",
		});

		expect(requestPrompt).toContain("The included rule.");
	});

	it("leaves an include outside the project as it is", async () => {
		const { requestPrompt } = await runWithFiles({
			"AGENTS.local.md": "See @../outside.md for the style.\n",
		});

		expect(requestPrompt).toContain("@../outside.md");
		expect(requestPrompt).not.toContain("The outside rule.");
	});

	it("expands the includes of the instruction file the core loaded", async () => {
		mkdirSync(join(agentDir, "docs"), { recursive: true });
		writeFileSync(join(agentDir, "docs", "core.md"), "The core rule.\n", "utf-8");

		const { requestPrompt } = await runWithFiles(
			{},
			[],
			[{ path: join(agentDir, "AGENTS.md"), content: "See @docs/core.md for the core rules.\n" }],
		);

		expect(requestPrompt).toContain("The core rule.");
	});

	it("sends a rule with paths when the agent touches a matching file", async () => {
		const { messages } = await runWithFiles(
			{
				".samantha/rules/frontend.md": "---\npaths:\n  - src/**\n---\nUse hooks in components.\n",
				"src/app.ts": "export const app = 1;\n",
			},
			[{ name: "read", args: { path: join("src", "app.ts") } }],
		);

		await waitFor(() => ruleMessages(messages).length > 0);
		const rules = ruleMessages(messages);
		expect(rules).toHaveLength(1);
		expect(rules[0]).toContain("Use hooks in components.");
	});

	it("does not send a rule with paths for a file it does not name", async () => {
		const { messages } = await runWithFiles(
			{
				".samantha/rules/backend.md": "---\npaths:\n  - server/**\n---\nUse the repository layer.\n",
				"src/other.ts": "export const other = 1;\n",
			},
			[{ name: "read", args: { path: join("src", "other.ts") } }],
		);

		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(ruleMessages(messages)).toHaveLength(0);
	});
});
