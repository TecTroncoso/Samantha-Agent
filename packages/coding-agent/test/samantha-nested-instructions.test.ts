import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import nestedInstructionsExtension from "../../../.samantha/extensions/nested-instructions.ts";
import { createHarness, getMessageText } from "./suite/harness.ts";

const MESSAGE_TYPE = "samantha-nested-instructions";

/** Wait until a check passes, or fail after the timeout. */
async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out waiting for the nested instructions");
}

/** The instruction messages the session received. */
function instructionMessages(messages: { role?: string; customType?: string }[]): string[] {
	return messages
		.filter((message) => message.role === "custom" && message.customType === MESSAGE_TYPE)
		.map((message) => getMessageText(message));
}

describe("nested instructions", () => {
	it("sends the instructions of the directory a read file belongs to", async () => {
		const harness = await createHarness({ extensionFactories: [nestedInstructionsExtension] });
		try {
			mkdirSync(join(harness.tempDir, "sub"), { recursive: true });
			writeFileSync(join(harness.tempDir, "sub", "AGENTS.md"), "Use tabs, not spaces.\n", "utf-8");
			writeFileSync(join(harness.tempDir, "sub", "file.txt"), "hello\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: join("sub", "file.txt") }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the file");

			await waitFor(() => instructionMessages(harness.session.messages).length > 0);
			const [instructions] = instructionMessages(harness.session.messages);
			expect(instructions).toContain("Use tabs, not spaces.");
			expect(instructions).toContain(join("sub", "AGENTS.md"));
		} finally {
			harness.cleanup();
		}
	});

	it("sends the instructions of a listed directory", async () => {
		const harness = await createHarness({
			extensionFactories: [nestedInstructionsExtension],
			initialActiveToolNames: ["read", "ls"],
		});
		try {
			mkdirSync(join(harness.tempDir, "sub"), { recursive: true });
			writeFileSync(join(harness.tempDir, "sub", "CLAUDE.md"), "Prefer named exports.\n", "utf-8");
			writeFileSync(join(harness.tempDir, "sub", "file.txt"), "hello\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("ls", { path: "sub" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("list the directory");

			await waitFor(() => instructionMessages(harness.session.messages).length > 0);
			const [instructions] = instructionMessages(harness.session.messages);
			expect(instructions).toContain("Prefer named exports.");
			expect(instructions).toContain(join("sub", "CLAUDE.md"));
		} finally {
			harness.cleanup();
		}
	});

	it("sends the instructions only once", async () => {
		const harness = await createHarness({ extensionFactories: [nestedInstructionsExtension] });
		try {
			mkdirSync(join(harness.tempDir, "sub"), { recursive: true });
			writeFileSync(join(harness.tempDir, "sub", "AGENTS.md"), "Use tabs, not spaces.\n", "utf-8");
			writeFileSync(join(harness.tempDir, "sub", "file.txt"), "hello\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: join("sub", "file.txt") }), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("read", { path: join("sub", "file.txt") }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the file twice");

			await waitFor(() => instructionMessages(harness.session.messages).length > 0);
			expect(instructionMessages(harness.session.messages)).toHaveLength(1);
		} finally {
			harness.cleanup();
		}
	});

	it("ignores files outside the project", async () => {
		const harness = await createHarness({ extensionFactories: [nestedInstructionsExtension] });
		try {
			const outside = join(harness.tempDir, "..", `outside-${Date.now()}`);
			mkdirSync(outside, { recursive: true });
			writeFileSync(join(outside, "AGENTS.md"), "Not for this project.\n", "utf-8");
			const file = join(outside, "file.txt");
			writeFileSync(file, "hello\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: file }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the file");

			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(instructionMessages(harness.session.messages)).toHaveLength(0);
		} finally {
			harness.cleanup();
		}
	});
});
