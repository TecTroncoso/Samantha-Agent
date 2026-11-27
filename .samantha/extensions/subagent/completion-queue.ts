/**
 * The completion queue of the background subagents.
 *
 * A subagent that ends while the parent is still working must not push its report into the
 * conversation right away: the parent would read it twice, once when it asks for the result and
 * once when the message arrives. The queue holds the completions until the next turn boundary,
 * and the parent consuming a result through the tool marks it so it is not replayed.
 *
 * It is dependency-free and clock-agnostic: every timestamp is passed in, so the behavior is
 * unit-testable against a fake clock.
 */

/**
 * A completion older than this at flush time is stale: replaying its full report into the model
 * context could re-enter state the conversation may already have used, so the parent gets a
 * compact notice instead. The parent is told never to poll, so a stale completion must still
 * announce itself.
 */
export const STALE_COMPLETION_MS = 90_000;

export interface DeliverableCompletion<T> {
	/** The settled task exactly as enqueued. */
	task: T;
	/** Clock value passed to enqueue when the task settled. */
	settledAt: number;
	/** True once now - settledAt has reached STALE_COMPLETION_MS. */
	stale: boolean;
}

export interface CompletionQueue<T extends { id: string }> {
	/** Record a settled completion. A duplicate enqueue for a delivered, pending, or consumed id is a no-op. */
	enqueue(task: T, settledAt: number): void;
	/** Mark a task's result as already consumed by the parent. Idempotent; unknown ids are remembered so a later completion is suppressed. */
	consume(taskId: string): void;
	/** Remove and return the still-pending completions in settle order, each with its staleness decision at `now`. Consumed entries are dropped and never returned. */
	takeDeliverable(now: number): Array<DeliverableCompletion<T>>;
	/** Return a taken completion whose forwarding failed to the pending queue, so a later flush retries it. A consumed id stays dropped. */
	requeue(entry: DeliverableCompletion<T>): void;
	/** Discard everything: pending completions and consumed/delivered bookkeeping. Used on session start and shutdown so nothing replays after a resume. */
	dropAll(): void;
	/** How many completions are waiting to be delivered. */
	pendingCount(): number;
}

export function createCompletionQueue<T extends { id: string }>(): CompletionQueue<T> {
	let pending: Array<{ task: T; settledAt: number }> = [];
	const consumed = new Set<string>();
	const delivered = new Set<string>();
	return {
		enqueue(task, settledAt) {
			if (consumed.has(task.id) || delivered.has(task.id) || pending.some((entry) => entry.task.id === task.id))
				return;
			pending.push({ task, settledAt });
		},
		consume(taskId) {
			consumed.add(taskId);
		},
		takeDeliverable(now) {
			const taken = pending;
			pending = [];
			const deliverable: Array<DeliverableCompletion<T>> = [];
			for (const entry of taken) {
				if (consumed.has(entry.task.id)) continue;
				delivered.add(entry.task.id);
				deliverable.push({
					task: entry.task,
					settledAt: entry.settledAt,
					stale: now - entry.settledAt >= STALE_COMPLETION_MS,
				});
			}
			return deliverable;
		},
		requeue(entry) {
			delivered.delete(entry.task.id);
			if (consumed.has(entry.task.id) || pending.some((pendingEntry) => pendingEntry.task.id === entry.task.id))
				return;
			pending.push({ task: entry.task, settledAt: entry.settledAt });
		},
		dropAll() {
			pending = [];
			consumed.clear();
			delivered.clear();
		},
		pendingCount() {
			return pending.length;
		},
	};
}
