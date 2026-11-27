import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createBackgroundSubagents } from "../../../.samantha/extensions/subagent/background.ts";
import { createCompletionQueue, STALE_COMPLETION_MS } from "../../../.samantha/extensions/subagent/completion-queue.ts";
import subagentExtension from "../../../.samantha/extensions/subagent/index.ts";
import { emptyUsage } from "../../../.samantha/extensions/subagent/types.ts";
import { createHarness, getMessageText, getToolResult } from "./suite/harness.ts";

describe("completion queue", () => {
	interface Task {
		id: string;
		output: string;
	}

	const task = (id: string): Task => ({ id, output: `the result of ${id}` });

	it("delivers each completion once", () => {
		const queue = createCompletionQueue<Task>();
		queue.enqueue(task("t1"), 1000);

		expect(queue.takeDeliverable(1100).map((entry) => entry.task.id)).toEqual(["t1"]);
		expect(queue.takeDeliverable(1200)).toEqual([]);
	});

	it("does not deliver a result the parent already read", () => {
		const queue = createCompletionQueue<Task>();
		queue.enqueue(task("t1"), 1000);
		queue.consume("t1");

		expect(queue.takeDeliverable(1100)).toEqual([]);
	});

	it("marks a completion as stale after the deadline", () => {
		const queue = createCompletionQueue<Task>();
		queue.enqueue(task("t1"), 1000);

		expect(queue.takeDeliverable(1000 + STALE_COMPLETION_MS - 1)[0].stale).toBe(false);

		queue.enqueue(task("t2"), 1000);
		expect(queue.takeDeliverable(1000 + STALE_COMPLETION_MS)[0].stale).toBe(true);
	});

	it("returns a completion whose delivery failed to the queue", () => {
		const queue = createCompletionQueue<Task>();
		queue.enqueue(task("t1"), 1000);
		const [entry] = queue.takeDeliverable(1100);
		queue.requeue(entry);

		expect(queue.takeDeliverable(1200).map((deliverable) => deliverable.task.id)).toEqual(["t1"]);
	});

	it("forgets everything on dropAll", () => {
		const queue = createCompletionQueue<Task>();
		queue.enqueue(task("t1"), 1000);
		queue.dropAll();

		expect(queue.pendingCount()).toBe(0);
	});
});

describe("background subagents", () => {
	/** A runner that finishes with the given output after a tick. */
	function runner(output: string) {
		return async (_id: string, _agent: string, task: string) => ({
			status: "completed" as const,
			output: `${output}: ${task}`,
			usage: emptyUsage(),
			model: "test/model",
		});
	}

	it("returns a running task and settles it later", async () => {
		const subagents = createBackgroundSubagents(runner("done"));
		const task = subagents.start("reviewer", "review the change");
		expect(task.status).toBe("running");

		const settled = await subagents.wait(task.id, 1000);
		expect(settled?.status).toBe("completed");
		expect(settled?.output).toBe("done: review the change");
	});

	it("delivers the result at the next turn boundary", async () => {
		const subagents = createBackgroundSubagents(runner("done"));
		const task = subagents.start("reviewer", "review the change");
		await subagents.wait(task.id, 1000);

		const deliverable = subagents.takeDeliverable(Date.now());
		expect(deliverable.map((entry) => entry.task.id)).toEqual([task.id]);
		expect(subagents.takeDeliverable(Date.now())).toEqual([]);
	});

	it("does not replay a result the parent already read", async () => {
		const subagents = createBackgroundSubagents(runner("done"));
		const task = subagents.start("reviewer", "review the change");
		await subagents.wait(task.id, 1000);

		subagents.consume(task.id);
		expect(subagents.takeDeliverable(Date.now())).toEqual([]);
	});

	it("stops a running task", async () => {
		const subagents = createBackgroundSubagents(async (_id, _agent, _task, _signal) => {
			await new Promise((resolve) => setTimeout(resolve, 50));
			return { status: "aborted" as const, output: "stopped", usage: emptyUsage() };
		});
		const task = subagents.start("reviewer", "long work");
		expect(subagents.stop(task.id)).toBe(true);

		const settled = await subagents.wait(task.id, 1000);
		expect(settled?.status).toBe("aborted");
	});

	it("reports an unknown task as missing", async () => {
		const subagents = createBackgroundSubagents(runner("done"));
		expect(await subagents.wait("nope", 10)).toBeUndefined();
		expect(subagents.stop("nope")).toBe(false);
	});
});

describe("background subagent tools", () => {
	it("starts a background subagent and reads its result", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("subagent", { agent: "nonexistent", task: "look around", background: true }),
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage(fauxToolCall("subagent_output", { taskId: "subagent-1", waitSeconds: 5 }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("delegate in the background");

			const started = getToolResult(harness, "subagent");
			expect(JSON.stringify(started.content)).toContain("Started background subagent subagent-1");

			const output = getToolResult(harness, "subagent_output");
			expect(JSON.stringify(output.content)).toContain("Unknown agent");
		} finally {
			harness.cleanup();
		}
	});

	it("rejects the background mode with parallel tasks", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("subagent", { tasks: [{ agent: "a", task: "x" }], background: true }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("delegate");

			const result = getToolResult(harness, "subagent");
			expect(JSON.stringify(result.content)).toContain("only runs a single subagent");
		} finally {
			harness.cleanup();
		}
	});

	it("reports an unknown background task", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("subagent_output", { taskId: "subagent-99", waitSeconds: 0 }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("read the result");

			const result = getToolResult(harness, "subagent_output");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("Unknown background subagent");
		} finally {
			harness.cleanup();
		}
	});

	it("tells the parent when the subagent ends", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("subagent", { agent: "nonexistent", task: "look around", background: true }),
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("delegate in the background");

			const notices = harness.session.messages
				.filter((message) => message.role === "custom" && message.customType === "samantha-background-subagent")
				.map((message) => getMessageText(message));
			expect(notices.join("\n")).toContain("subagent-1");
		} finally {
			harness.cleanup();
		}
	});
});
