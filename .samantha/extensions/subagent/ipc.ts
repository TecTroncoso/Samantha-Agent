/**
 * The parent's side of the IPC channel of a background subagent.
 *
 * A notification is acknowledged at once and goes to the parent's message queue. A query gets a
 * deadline: if the parent does not answer in time, the child reads a bounded error and keeps
 * working on what does not depend on the answer.
 */

import type { ChildProcess } from "node:child_process";
import {
	CHILD_QUERY_TIMEOUT_ERROR,
	CHILD_QUERY_TIMEOUT_MS,
	CHILD_STEER_TIMEOUT_MS,
	parseChildFrame,
	parseSteerAck,
} from "./messaging.ts";

/** How a subagent talks to its parent while it runs. */
export interface SubagentIpc {
	/** A notification the child sent. */
	onNotification: (message: string) => void;
	/** A question the child asked. */
	onQuery: (requestId: string, question: string) => void;
	/** A question that was not answered in time. */
	onQueryExpired: (requestId: string) => void;
	/** The process of the child, and the timers of its pending queries. */
	onSpawn: (proc: ChildProcess, queries: Map<string, NodeJS.Timeout>) => void;
}

/** A steer waiting for the child to acknowledge it. */
interface PendingSteer {
	resolve: () => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
}

/** The steers each child has not acknowledged yet, keyed by process. */
const pendingSteers = new WeakMap<ChildProcess, Map<string, PendingSteer>>();
let nextSteerId = 0;

/**
 * Send a steer to a child and wait for it to acknowledge it.
 *
 * The acknowledgement means the child received the instruction, not that it already acted on it.
 */
export function steerChild(proc: ChildProcess, message: string): Promise<void> {
	const id = `s${++nextSteerId}`;
	return new Promise((resolve, reject) => {
		const pending = pendingSteers.get(proc) ?? new Map<string, PendingSteer>();
		pendingSteers.set(proc, pending);
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(new Error("the subagent did not acknowledge the steer in time"));
		}, CHILD_STEER_TIMEOUT_MS);
		pending.set(id, { resolve, reject, timer });
		proc.send({ id, kind: "steer", message });
	});
}

/** Listen to what a subagent says over its IPC channel. */
export function attachSubagentIpc(proc: ChildProcess, ipc: SubagentIpc): void {
	const queries = new Map<string, NodeJS.Timeout>();
	ipc.onSpawn(proc, queries);
	proc.on("message", (value) => {
		// The acknowledgement of a steer the parent sent.
		const ack = parseSteerAck(value);
		if (ack) {
			const pending = pendingSteers.get(proc)?.get(ack.id);
			if (pending) {
				clearTimeout(pending.timer);
				pendingSteers.get(proc)?.delete(ack.id);
				if (ack.accepted) pending.resolve();
				else pending.reject(new Error(ack.error ?? "the subagent rejected the steer"));
			}
			return;
		}
		const parsed = parseChildFrame(value);
		if (!parsed.frame) {
			if (parsed.id) proc.send({ id: parsed.id, kind: "reply", error: parsed.error });
			return;
		}
		if (parsed.frame.kind === "notification") {
			ipc.onNotification(parsed.frame.message);
			proc.send({ id: parsed.frame.id, kind: "ack", accepted: true });
			return;
		}
		const requestId = parsed.frame.id;
		ipc.onQuery(requestId, parsed.frame.message);
		queries.set(
			requestId,
			setTimeout(() => {
				queries.delete(requestId);
				ipc.onQueryExpired(requestId);
				proc.send({ id: requestId, kind: "reply", error: CHILD_QUERY_TIMEOUT_ERROR });
			}, CHILD_QUERY_TIMEOUT_MS),
		);
	});
	proc.on("close", () => {
		for (const timer of queries.values()) clearTimeout(timer);
		queries.clear();
	});
}
