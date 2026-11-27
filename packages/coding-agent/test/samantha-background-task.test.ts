import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import backgroundTaskExtension from "../../../.samantha/extensions/background-task/index.ts";
import { stopAllTasks } from "../../../.samantha/extensions/background-task/tasks.ts";
import permissionsExtension from "../../../.samantha/extensions/permissions/index.ts";
import { createHarness, getMessageText, getToolResult } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-background-agent-"));
const workDir = mkdtempSync(join(tmpdir(), "samantha-background-work-"));

/** Wait until a check passes, or fail after the timeout. */
async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out waiting for the background task");
}

/** Whether a task log exists and contains the given text. */
function logContains(logPath: string, text: string): boolean {
	if (!existsSync(logPath)) return false;
	return readFileSync(logPath, "utf-8").includes(text);
}

/** Remove a directory, retrying while a task process still holds it open. */
function removeDirectory(directory: string): void {
	rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

describe("background tasks", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(join(agentDir, "permissions.json"), { force: true });
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		stopAllTasks(agentDir);
		removeDirectory(agentDir);
		removeDirectory(workDir);
	});

	it("starts a task and returns its id", async () => {
		const harness = await createHarness({ extensionFactories: [backgroundTaskExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("background_task", {
						command: "echo hello-from-background",
						cwd: workDir,
						description: "greeting",
					}),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("start a task");

			const started = getToolResult(harness, "background_task");
			const details = started.details as { id: string; logPath: string };
			expect(started.isError).toBeFalsy();
			expect(details.id).toMatch(/^task_/);
			expect(JSON.stringify(started.content)).toContain(details.id);
			await waitFor(() => existsSync(details.logPath));
		} finally {
			harness.cleanup();
		}
	});

	it("returns the output of a task that already finished", async () => {
		const harness = await createHarness({ extensionFactories: [backgroundTaskExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("background_task", { command: "echo task-output-line", cwd: workDir }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("start a task");
			const started = getToolResult(harness, "background_task");
			const details = started.details as { id: string; logPath: string };

			await waitFor(() => logContains(details.logPath, "task-output-line"));

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("task_output", { taskId: details.id }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the output");

			const result = getToolResult(harness, "task_output");
			expect(result.isError).toBeFalsy();
			expect(JSON.stringify(result.content)).toContain("task-output-line");
			expect(JSON.stringify(result.content)).toContain(details.id);
		} finally {
			harness.cleanup();
		}
	});

	it("stops a running task", async () => {
		const harness = await createHarness({ extensionFactories: [backgroundTaskExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("background_task", { command: "sleep 30", cwd: workDir }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("start a long task");
			const started = getToolResult(harness, "background_task");
			const details = started.details as { id: string };

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("task_stop", { taskId: details.id }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("stop the task");

			const stopped = getToolResult(harness, "task_stop");
			expect(stopped.isError).toBeFalsy();
			expect(JSON.stringify(stopped.content)).toContain("stopped");
		} finally {
			harness.cleanup();
		}
	});

	it("reports an unknown task id", async () => {
		const harness = await createHarness({ extensionFactories: [backgroundTaskExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("task_output", { taskId: "task_missing" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the output");

			const result = getToolResult(harness, "task_output");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("no background task with id task_missing");
		} finally {
			harness.cleanup();
		}
	});

	it("notifies the session when a task ends, so the agent does not poll for it", async () => {
		const harness = await createHarness({ extensionFactories: [backgroundTaskExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("background_task", { command: "echo notification-line", cwd: workDir }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("started"),
				fauxAssistantMessage("the task finished"),
			]);
			await harness.session.prompt("start a task");
			const started = getToolResult(harness, "background_task");
			const details = started.details as { id: string };

			const isNotification = (message: { role?: string; customType?: string }): boolean =>
				message.role === "custom" && message.customType === "samantha-background-task-finished";
			await waitFor(() => harness.session.messages.some(isNotification));

			const notification = harness.session.messages.find(isNotification);
			const text = getMessageText(notification);
			expect(text).toContain(details.id);
			expect(text).toContain("notification-line");
			expect(text).toContain("Do not poll for it again");
		} finally {
			harness.cleanup();
		}
	});

	it("does not notify the session about a task the agent stopped", async () => {
		const harness = await createHarness({ extensionFactories: [backgroundTaskExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("background_task", { command: "sleep 30", cwd: workDir }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("start a long task");
			const started = getToolResult(harness, "background_task");
			const details = started.details as { id: string };

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("task_stop", { taskId: details.id }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("stop the task");

			// The stopped task ends after the session is gone, so give it a moment to report.
			await new Promise((resolve) => setTimeout(resolve, 500));
			const notifications = harness.session.messages.filter(
				(message) => message.role === "custom" && message.customType === "samantha-background-task-finished",
			);
			expect(notifications).toHaveLength(0);
		} finally {
			harness.cleanup();
		}
	});

	it("applies the bash rules to background tasks", async () => {
		writeFileSync(
			join(agentDir, "permissions.json"),
			JSON.stringify({ rules: [{ tool: "bash", pattern: "rm -rf*", behavior: "deny" }] }),
			"utf-8",
		);
		const harness = await createHarness({
			extensionFactories: [backgroundTaskExtension, permissionsExtension],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("background_task", { command: "rm -rf build", cwd: workDir }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("start a task");

			const result = getToolResult(harness, "background_task");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("Permission denied");
		} finally {
			harness.cleanup();
		}
	});
});
