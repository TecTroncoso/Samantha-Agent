import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import notificationsExtension from "../../../.samantha/extensions/notifications/index.ts";
import { createHarness, createTestUiContext, type Harness } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-notifications-agent-"));

/** Write the notification settings of the agent directory. */
function writeSettings(settings: Record<string, unknown>): void {
	writeFileSync(join(agentDir, "notifications.json"), JSON.stringify(settings), "utf-8");
}

/** Capture what the extension writes to the terminal. */
function captureOutput(): { reads: () => string; restore: () => void } {
	const chunks: string[] = [];
	const original = process.stdout.write;
	process.stdout.write = ((chunk: unknown) => {
		chunks.push(String(chunk));
		return true;
	}) as typeof process.stdout.write;
	return {
		reads: () => chunks.join(""),
		restore: () => {
			process.stdout.write = original;
		},
	};
}

/** Run a prompt with the notifications extension, in the given mode. */
async function runWithNotifications(mode: "tui" | "print", extraExtensions: Array<(pi: ExtensionAPI) => void> = []) {
	const output = captureOutput();
	let harness: Harness | undefined;
	try {
		harness = await createHarness({ extensionFactories: [notificationsExtension, ...extraExtensions] });
		harness.session.extensionRunner.setUIContext(createTestUiContext(), mode);
		harness.setResponses([fauxAssistantMessage("done")]);
		await harness.session.prompt("hello");
		return output.reads();
	} finally {
		harness?.cleanup();
		output.restore();
	}
}

describe("notifications", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("writes nothing in print mode", async () => {
		writeSettings({ enabled: true, minRunSeconds: 0 });

		const output = await runWithNotifications("print");

		expect(output).not.toContain("]9;");
	});

	it("tells the user when a run that took long enough ends", async () => {
		writeSettings({ enabled: true, minRunSeconds: 0 });

		const output = await runWithNotifications("tui");

		expect(output).toContain("]9;Samantha: Run finished in");
	});

	it("does not report a run that was too short", async () => {
		writeSettings({ enabled: true, minRunSeconds: 3600 });

		const output = await runWithNotifications("tui");

		expect(output).not.toContain("]9;");
	});

	it("does not write anything when they are disabled", async () => {
		writeSettings({ enabled: false, minRunSeconds: 0 });

		const output = await runWithNotifications("tui");

		expect(output).not.toContain("]9;");
	});

	it("tells the user when a background task ends", async () => {
		writeSettings({ enabled: true, minRunSeconds: 3600 });

		const emitter = (pi: ExtensionAPI): void => {
			pi.on("before_agent_start", async () => {
				pi.events.emit("samantha:background_task_finished", { id: "1", command: "npm test", exitCode: 0 });
			});
		};
		const output = await runWithNotifications("tui", [emitter]);

		expect(output).toContain("npm test finished (code 0)");
	});

	it("does not let a message inject escape sequences", async () => {
		writeSettings({ enabled: true, minRunSeconds: 3600 });

		const emitter = (pi: ExtensionAPI): void => {
			pi.on("before_agent_start", async () => {
				pi.events.emit("samantha:notification", { kind: "permission", message: "bad\x1b]9;injected" });
			});
		};
		const output = await runWithNotifications("tui", [emitter]);

		// The escape character is stripped, so the message cannot start a sequence of its own.
		expect(output).not.toContain("\x1b]9;injected");
		expect(output).toContain("Samantha: bad");
	});
});
