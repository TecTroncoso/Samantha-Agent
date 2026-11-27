import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import questionExtension from "../../../.samantha/extensions/question.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult } from "./suite/harness.ts";

/** Ask one question with the given options and return the tool result text. */
async function ask(
	ui: {
		select?: (title: string, options: string[]) => Promise<string | undefined>;
		input?: () => Promise<string | undefined>;
	},
	questions: Array<{ question: string; options?: Array<{ label: string }> }>,
): Promise<{ text: string; isError: boolean }> {
	const harness = await createHarness({ extensionFactories: [questionExtension] });
	try {
		await harness.session.bindExtensions({
			uiContext: createTestUiContext({
				select: async (title, options) => (ui.select ? ui.select(title, options) : undefined),
				input: async () => (ui.input ? ui.input() : undefined),
			}),
		});
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("question", { questions }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("ask me");
		const result = getToolResult(harness, "question");
		return { text: getMessageText(result), isError: result.isError === true };
	} finally {
		harness.cleanup();
	}
}

describe("question tool", () => {
	it("returns the option the user picked", async () => {
		const result = await ask({ select: async (_title, options) => options[1] }, [
			{ question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }] },
		]);

		expect(result.isError).toBe(false);
		expect(result.text).toContain('"Which database?"="SQLite"');
		expect(result.text).toContain("You can now continue with the user's answers in mind.");
	});

	it("lets the user type an answer that is not one of the options", async () => {
		const result = await ask(
			{
				select: async (_title, options) => options[options.length - 1],
				input: async () => "MySQL",
			},
			[{ question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }] }],
		);

		expect(result.isError).toBe(false);
		expect(result.text).toContain('"Which database?"="MySQL"');
	});

	it("asks a question without options as free text", async () => {
		const result = await ask({ input: async () => "  yes  " }, [{ question: "Should I continue?" }]);

		expect(result.isError).toBe(false);
		expect(result.text).toContain('"Should I continue?"="yes"');
	});

	it("reports an error when the user dismisses the dialog", async () => {
		const result = await ask({ select: async () => undefined }, [
			{ question: "Which database?", options: [{ label: "Postgres" }] },
		]);

		expect(result.isError).toBe(true);
		expect(result.text).toContain("The user dismissed the question");
	});

	it("reports an error when there is no interactive UI", async () => {
		const harness = await createHarness({ extensionFactories: [questionExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("question", {
						questions: [{ question: "Which database?", options: [{ label: "Postgres" }] }],
					}),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("ask me");

			const result = getToolResult(harness, "question");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("There is no interactive UI to ask the question");
		} finally {
			harness.cleanup();
		}
	});
});
