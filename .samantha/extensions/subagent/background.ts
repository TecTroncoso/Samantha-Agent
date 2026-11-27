/**
 * The background subagents.
 *
 * A subagent started in the background returns its task id at once, so the parent can keep
 * working. When it ends, its result goes to the completion queue and reaches the parent at the
 * next turn boundary. A result the parent already read through the tool is not replayed.
 */

import { type CompletionQueue, createCompletionQueue, type DeliverableCompletion } from "./completion-queue.ts";
import { emptyUsage, type UsageStats } from "./types.ts";

/** A background subagent run. */
export interface BackgroundSubagent {
	id: string;
	agent: string;
	task: string;
	status: "running" | "completed" | "failed" | "aborted";
	startedAt: number;
	endedAt?: number;
	output: string;
	usage: UsageStats;
	model?: string;
}

/** The result of one background run, as the runner reports it. */
export interface BackgroundResult {
	status: "completed" | "failed" | "aborted";
	output: string;
	usage: UsageStats;
	model?: string;
}

/** Starts a subagent and returns when it finishes. */
export type BackgroundRunner = (
	id: string,
	agent: string,
	task: string,
	signal: AbortSignal,
) => Promise<BackgroundResult>;

/** How many finished tasks are kept for the record. */
const FINISHED_RETENTION = 50;

export interface BackgroundSubagents {
	/** Start a subagent in the background and return its record. */
	start(agent: string, task: string): BackgroundSubagent;
	/** Read a task's record. */
	get(id: string): BackgroundSubagent | undefined;
	/** The tasks, newest first. */
	list(): BackgroundSubagent[];
	/** Wait for a task to finish, up to a timeout. */
	wait(id: string, timeoutMs: number): Promise<BackgroundSubagent | undefined>;
	/** Stop a running task. Returns false when it had already finished. */
	stop(id: string): boolean;
	/** Stop every running task, for the end of the session. */
	stopAll(): void;
	/** The completions that are ready to be told to the parent. */
	takeDeliverable(now: number): Array<DeliverableCompletion<BackgroundSubagent>>;
	/** Mark a result as read, so it is not replayed. */
	consume(id: string): void;
	/** How many completions are waiting to be delivered. */
	pendingCount(): number;
}

export function createBackgroundSubagents(runner: BackgroundRunner): BackgroundSubagents {
	const tasks = new Map<string, BackgroundSubagent>();
	const controllers = new Map<string, AbortController>();
	const waiters = new Map<string, Array<() => void>>();
	const finishedOrder: string[] = [];
	const queue: CompletionQueue<BackgroundSubagent> = createCompletionQueue<BackgroundSubagent>();
	let nextId = 0;

	/** Forget the oldest finished tasks, so a long session does not grow without limit. */
	function pruneFinished(): void {
		while (finishedOrder.length > FINISHED_RETENTION) {
			const oldest = finishedOrder.shift();
			if (oldest) tasks.delete(oldest);
		}
	}

	/** Record the end of a run and let the waiters and the parent know. */
	function settle(id: string, result: BackgroundResult): void {
		const task = tasks.get(id);
		if (!task) return;
		task.status = result.status;
		task.output = result.output;
		task.usage = result.usage;
		task.model = result.model;
		task.endedAt = Date.now();
		controllers.delete(id);
		finishedOrder.push(id);
		queue.enqueue(task, task.endedAt);
		for (const resolve of waiters.get(id) ?? []) resolve();
		waiters.delete(id);
		pruneFinished();
	}

	return {
		start(agent, taskDescription) {
			const id = `subagent-${++nextId}`;
			const task: BackgroundSubagent = {
				id,
				agent,
				task: taskDescription,
				status: "running",
				startedAt: Date.now(),
				output: "",
				usage: emptyUsage(),
			};
			tasks.set(id, task);
			const controller = new AbortController();
			controllers.set(id, controller);
			void runner(id, agent, taskDescription, controller.signal)
				.then((result) => settle(id, result))
				.catch((error: unknown) => {
					const message = error instanceof Error ? error.message : String(error);
					settle(id, { status: "failed", output: message, usage: emptyUsage() });
				});
			return task;
		},

		get(id) {
			return tasks.get(id);
		},

		list() {
			return [...tasks.values()].sort((a, b) => b.startedAt - a.startedAt);
		},

		async wait(id, timeoutMs) {
			const task = tasks.get(id);
			if (!task) return undefined;
			if (task.status !== "running") return task;
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, timeoutMs);
				const pending = waiters.get(id) ?? [];
				pending.push(() => {
					clearTimeout(timer);
					resolve();
				});
				waiters.set(id, pending);
			});
			return tasks.get(id);
		},

		stop(id) {
			const controller = controllers.get(id);
			if (!controller) return false;
			controller.abort();
			return true;
		},

		stopAll() {
			for (const controller of controllers.values()) controller.abort();
		},

		takeDeliverable(now) {
			return queue.takeDeliverable(now);
		},

		consume(id) {
			queue.consume(id);
		},

		pendingCount() {
			return queue.pendingCount();
		},
	};
}
