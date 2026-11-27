/**
 * The message queue of the parent.
 *
 * Notifications and queries of a subagent are not handed straight to the model: they wait here
 * until the next turn boundary. A notification that is too old is dropped, a query has a life of
 * its own (answered, expired, or invalidated when its task ends), and only what is still live
 * reaches the parent. That is what stops a late message from re-entering the conversation after
 * its task is already done.
 */

export const STALE_NOTIFICATION_MS = 90_000;
/** Appended to a query that expired before the parent's turn boundary. */
export const EXPIRED_QUERY_LINE =
	"This query expired before it reached you; a reply is delivered to the task as a message.";

export type AgentMessageKind = "notification" | "query";

export interface PendingAgentMessage {
	taskId: string;
	agent: string;
	kind: AgentMessageKind;
	content: string;
	requestId?: string;
	enqueuedAt: number;
	/** True when the query expired before the parent saw it. */
	expired?: boolean;
}

export interface AgentMessageQueue {
	/** Enqueue an ordinary notification from a subagent. */
	enqueueNotification(task: { id: string; agent: string }, content: string, enqueuedAt: number): void;
	/** Enqueue an interactive query from a subagent. */
	enqueueQuery(task: { id: string; agent: string }, requestId: string, question: string, enqueuedAt: number): void;
	/** Mark a query as consumed, so it is never delivered. */
	consumeQuery(taskId: string, requestId: string): void;
	/** Mark a query as expired, so it is never delivered. */
	expireQuery(taskId: string, requestId: string): void;
	/** Mark a query that timed out as expired, but let it reach the parent once with a note. */
	markQueryExpired(taskId: string, requestId: string): void;
	/** Invalidate all pending messages of a settled or cancelled task. */
	invalidateTask(taskId: string): void;
	/** Return the deliverable messages in enqueue order, dropping the stale and consumed ones. */
	takeDeliverable(now: number, isTaskLive: (taskId: string) => boolean): PendingAgentMessage[];
	/** How many messages are waiting to be delivered. */
	pendingCount(): number;
	/** Discard everything, on session change or shutdown. */
	dropAll(): void;
}

export function createAgentMessageQueue(): AgentMessageQueue {
	let pending: PendingAgentMessage[] = [];
	const consumedQueries = new Set<string>();
	const expiredQueries = new Set<string>();
	const invalidatedTasks = new Set<string>();

	const queryKey = (taskId: string, requestId: string) => `${taskId}:${requestId}`;

	return {
		enqueueNotification(task, content, enqueuedAt) {
			if (invalidatedTasks.has(task.id)) return;
			pending.push({
				taskId: task.id,
				agent: task.agent,
				kind: "notification",
				content,
				enqueuedAt,
			});
		},

		enqueueQuery(task, requestId, question, enqueuedAt) {
			const key = queryKey(task.id, requestId);
			if (invalidatedTasks.has(task.id) || consumedQueries.has(key) || expiredQueries.has(key)) return;
			if (pending.some((msg) => msg.kind === "query" && msg.taskId === task.id && msg.requestId === requestId))
				return;
			pending.push({
				taskId: task.id,
				agent: task.agent,
				kind: "query",
				content: `Subagent ${task.agent} asks (task ${task.id}, request ${requestId}):\n${question}`,
				requestId,
				enqueuedAt,
			});
		},

		consumeQuery(taskId, requestId) {
			consumedQueries.add(queryKey(taskId, requestId));
			pending = pending.filter(
				(msg) => !(msg.kind === "query" && msg.taskId === taskId && msg.requestId === requestId),
			);
		},

		expireQuery(taskId, requestId) {
			expiredQueries.add(queryKey(taskId, requestId));
			pending = pending.filter(
				(msg) => !(msg.kind === "query" && msg.taskId === taskId && msg.requestId === requestId),
			);
		},

		markQueryExpired(taskId, requestId) {
			const queued = pending.find(
				(msg) => msg.kind === "query" && msg.taskId === taskId && msg.requestId === requestId,
			);
			if (!queued) {
				expiredQueries.add(queryKey(taskId, requestId));
				return;
			}
			if (queued.expired) return;
			queued.content = `${queued.content}\n${EXPIRED_QUERY_LINE}`;
			queued.expired = true;
		},

		invalidateTask(taskId) {
			invalidatedTasks.add(taskId);
			pending = pending.filter((msg) => msg.taskId !== taskId);
		},

		takeDeliverable(now, isTaskLive) {
			const taken = pending;
			pending = [];
			const deliverable: PendingAgentMessage[] = [];
			for (const msg of taken) {
				if (invalidatedTasks.has(msg.taskId)) continue;
				if (!isTaskLive(msg.taskId)) continue;
				if (msg.kind === "query") {
					const key = queryKey(msg.taskId, msg.requestId!);
					if (consumedQueries.has(key) || expiredQueries.has(key)) continue;
				} else if (now - msg.enqueuedAt >= STALE_NOTIFICATION_MS) {
					continue;
				}
				deliverable.push(msg);
			}
			return deliverable;
		},

		pendingCount() {
			return pending.length;
		},

		dropAll() {
			pending = [];
			consumedQueries.clear();
			expiredQueries.clear();
			invalidatedTasks.clear();
		},
	};
}
