import { describe, expect, it } from "vitest";
import {
	createAgentMessageQueue,
	STALE_NOTIFICATION_MS,
} from "../../../.samantha/extensions/subagent/message-queue.ts";
import {
	CHILD_QUERY_TIMEOUT_ERROR,
	ChildMessenger,
	type IpcEndpoint,
	parseChildFrame,
	parseSteerAck,
	parseSteerFrame,
} from "../../../.samantha/extensions/subagent/messaging.ts";

/** A fake IPC endpoint that records what the child sent and lets the test answer. */
function fakeEndpoint(): IpcEndpoint & { sent: Array<Record<string, unknown>>; receive: (value: unknown) => void } {
	const sent: Array<Record<string, unknown>> = [];
	const listeners: Array<(value: unknown) => void> = [];
	return {
		sent,
		connected: true,
		send(message, callback) {
			sent.push(message as Record<string, unknown>);
			callback?.(null);
			return true;
		},
		on(event, listener) {
			if (event === "message") listeners.push(listener as (value: unknown) => void);
			return undefined;
		},
		receive(value) {
			for (const listener of listeners) listener(value);
		},
	};
}

describe("the child protocol", () => {
	it("accepts a well-formed notification", () => {
		const parsed = parseChildFrame({ id: "n1", kind: "notification", message: "hello" });
		expect(parsed.frame).toEqual({ id: "n1", kind: "notification", message: "hello" });
	});

	it("accepts a well-formed query", () => {
		const parsed = parseChildFrame({ id: "q1", kind: "query", message: "which file?" });
		expect(parsed.frame).toEqual({ id: "q1", kind: "query", message: "which file?" });
	});

	it("rejects an unknown kind", () => {
		expect(parseChildFrame({ id: "n1", kind: "other", message: "x" }).error).toBeTruthy();
	});

	it("rejects a message that is too big", () => {
		expect(parseChildFrame({ id: "n1", kind: "notification", message: "x".repeat(9000) }).error).toBeTruthy();
	});

	it("rejects a bad correlation id", () => {
		expect(parseChildFrame({ id: "x1", kind: "notification", message: "x" }).error).toBeTruthy();
	});

	it("rejects an extra field", () => {
		expect(parseChildFrame({ id: "n1", kind: "notification", message: "x", extra: 1 }).error).toBeTruthy();
	});
});

describe("the steer protocol", () => {
	it("accepts a well-formed steer", () => {
		expect(parseSteerFrame({ id: "s1", kind: "steer", message: "focus on permissions" })).toEqual({
			id: "s1",
			kind: "steer",
			message: "focus on permissions",
		});
	});

	it("rejects a steer with a bad id", () => {
		expect(parseSteerFrame({ id: "n1", kind: "steer", message: "x" })).toBeUndefined();
	});

	it("rejects a steer that is too big", () => {
		expect(parseSteerFrame({ id: "s1", kind: "steer", message: "x".repeat(9000) })).toBeUndefined();
	});

	it("accepts an acknowledgement of a steer", () => {
		expect(parseSteerAck({ id: "s1", kind: "ack", accepted: true })).toEqual({ id: "s1", accepted: true });
	});

	it("does not read a notification ack as a steer ack", () => {
		expect(parseSteerAck({ id: "n1", kind: "ack", accepted: true })).toBeUndefined();
	});
});

describe("the child messenger", () => {
	it("resolves a notification when the parent acknowledges it", async () => {
		const endpoint = fakeEndpoint();
		const messenger = new ChildMessenger(endpoint);
		const pending = messenger.notify("hello");
		endpoint.receive({ id: "n1", kind: "ack", accepted: true });

		await expect(pending).resolves.toBeUndefined();
	});

	it("rejects a notification the parent refused", async () => {
		const endpoint = fakeEndpoint();
		const messenger = new ChildMessenger(endpoint);
		const pending = messenger.notify("hello");
		endpoint.receive({ id: "n1", kind: "ack", accepted: false, error: "no" });

		await expect(pending).rejects.toThrow("no");
	});

	it("answers a query with the reply of the parent", async () => {
		const endpoint = fakeEndpoint();
		const messenger = new ChildMessenger(endpoint);
		const pending = messenger.query("which file?");
		endpoint.receive({ id: "q1", kind: "reply", message: "src/app.ts" });

		await expect(pending).resolves.toBe("src/app.ts");
	});

	it("times out a query the parent never answered", async () => {
		const endpoint = fakeEndpoint();
		const timers: Array<() => void> = [];
		const messenger = new ChildMessenger(endpoint, (fn) => {
			timers.push(fn);
			return () => {};
		});
		const pending = messenger.query("which file?");
		for (const fire of timers) fire();

		await expect(pending).rejects.toThrow(CHILD_QUERY_TIMEOUT_ERROR);
	});

	it("rejects a message that is too big before sending it", async () => {
		const messenger = new ChildMessenger(fakeEndpoint());
		await expect(messenger.notify("x".repeat(9000))).rejects.toThrow("8KiB");
	});

	it("rejects everything once the channel is closed", async () => {
		const messenger = new ChildMessenger(fakeEndpoint());
		messenger.close();
		await expect(messenger.notify("hello")).rejects.toThrow("channel closed");
	});

	it("calls the steer handler and acknowledges the steer", () => {
		const endpoint = fakeEndpoint();
		const messenger = new ChildMessenger(endpoint);
		const received: string[] = [];
		messenger.onSteer((message) => received.push(message));

		endpoint.receive({ id: "s1", kind: "steer", message: "focus on permissions" });

		expect(received).toEqual(["focus on permissions"]);
		expect(endpoint.sent).toEqual([{ id: "s1", kind: "ack", accepted: true }]);
	});
});

describe("the parent message queue", () => {
	const task = { id: "t1", agent: "reviewer" };

	it("delivers a notification once", () => {
		const queue = createAgentMessageQueue();
		queue.enqueueNotification(task, "hello", 1000);

		expect(queue.takeDeliverable(1100, () => true).map((msg) => msg.content)).toEqual(["hello"]);
		expect(queue.takeDeliverable(1200, () => true)).toEqual([]);
	});

	it("drops a notification that is too old", () => {
		const queue = createAgentMessageQueue();
		queue.enqueueNotification(task, "hello", 1000);

		expect(queue.takeDeliverable(1000 + STALE_NOTIFICATION_MS, () => true)).toEqual([]);
	});

	it("does not deliver a query that was answered", () => {
		const queue = createAgentMessageQueue();
		queue.enqueueQuery(task, "q1", "which file?", 1000);
		queue.consumeQuery(task.id, "q1");

		expect(queue.takeDeliverable(1100, () => true)).toEqual([]);
	});

	it("does not deliver anything of a settled task", () => {
		const queue = createAgentMessageQueue();
		queue.enqueueNotification(task, "hello", 1000);
		queue.invalidateTask(task.id);

		expect(queue.takeDeliverable(1100, () => true)).toEqual([]);
	});

	it("marks an expired query with a note", () => {
		const queue = createAgentMessageQueue();
		queue.enqueueQuery(task, "q1", "which file?", 1000);
		queue.markQueryExpired(task.id, "q1");

		const [message] = queue.takeDeliverable(1100, () => true);
		expect(message.expired).toBe(true);
		expect(message.content).toContain("expired before it reached you");
	});
});
