/**
 * Registry of background tasks: shell commands that keep running while the agent works.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";

/** State of a background task. */
export type TaskState = "running" | "exited" | "stopped" | "unknown";

/** What is known about a background task. */
export interface BackgroundTask {
	id: string;
	command: string;
	cwd: string;
	pid: number | undefined;
	startedAt: string;
	logPath: string;
	state: TaskState;
	exitCode: number | undefined;
	signal: string | undefined;
}

/** The tasks started in this session, by id. */
const tasks = new Map<string, BackgroundTask>();

/** The functions called when a task ends. */
const exitListeners = new Set<(task: BackgroundTask) => void>();

/** Call a function when a task ends, so the session can be told without polling for it. */
export function onTaskExit(listener: (task: BackgroundTask) => void): () => void {
	exitListeners.add(listener);
	return () => exitListeners.delete(listener);
}

/** Tell the listeners that a task ended. */
function notifyExit(task: BackgroundTask): void {
	for (const listener of exitListeners) listener(task);
}

/** The directory that holds the task logs and metadata. */
export function taskDirectory(agentDir: string): string {
	return join(agentDir, "tasks");
}

/** Write the task metadata next to its log, so a later session can still describe the task. */
function writeMetadata(task: BackgroundTask, agentDir: string): void {
	try {
		writeFileSync(join(taskDirectory(agentDir), `${task.id}.json`), `${JSON.stringify(task, null, 2)}\n`, "utf-8");
	} catch {
		// The metadata is a convenience; the log is the important part.
	}
}

/** Kill a process and everything it started. */
function killProcessTree(pid: number): void {
	if (process.platform === "win32") {
		const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
		const killer = spawn(taskkill, ["/F", "/T", "/PID", String(pid)], {
			stdio: "ignore",
			detached: true,
			windowsHide: true,
		});
		killer.once("error", () => {});
		return;
	}
	try {
		// The child is a process group leader, so the negative pid reaches its whole tree.
		process.kill(-pid, "SIGTERM");
	} catch {
		// The process is already gone.
	}
	const forceKill = setTimeout(() => {
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			// The process exited on its own.
		}
	}, 5000);
	forceKill.unref();
}

/** Start a command in the background and return its record. */
export function startTask(command: string, cwd: string, agentDir: string): BackgroundTask {
	const id = `task_${randomBytes(4).toString("hex")}`;
	const directory = taskDirectory(agentDir);
	mkdirSync(directory, { recursive: true });
	const logPath = join(directory, `${id}.log`);

	const shell = getShellConfig();
	const commandFromStdin = shell.commandTransport === "stdin";
	const child = spawn(shell.shell, commandFromStdin ? shell.args : [...shell.args, command], {
		cwd,
		detached: true,
		env: process.env,
		stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
		windowsHide: true,
	});

	const log = createWriteStream(logPath, { flags: "a" });
	child.stdout?.on("data", (chunk: Buffer) => log.write(chunk));
	child.stderr?.on("data", (chunk: Buffer) => log.write(chunk));
	if (commandFromStdin) {
		child.stdin?.on("error", () => {});
		child.stdin?.end(command);
	}

	const task: BackgroundTask = {
		id,
		command,
		cwd,
		pid: child.pid,
		startedAt: new Date().toISOString(),
		logPath,
		state: "running",
		exitCode: undefined,
		signal: undefined,
	};
	tasks.set(id, task);
	writeMetadata(task, agentDir);

	child.once("error", (error) => {
		log.write(`\nTask failed to start: ${error.message}\n`);
		task.state = "exited";
		task.exitCode = 1;
		writeMetadata(task, agentDir);
		log.end(() => notifyExit(task));
	});
	child.once("exit", (code, signal) => {
		// A task the agent stopped keeps the state it was given, so the session does not
		// report a command the model ended on purpose as a command that failed.
		if (task.state !== "stopped") {
			task.state = "exited";
			task.exitCode = code ?? undefined;
			task.signal = signal ?? undefined;
		}
		writeMetadata(task, agentDir);
		log.end(() => notifyExit(task));
	});

	// A background task must not keep the agent process alive.
	child.unref();
	// The standard streams of a spawned process are sockets at runtime, but typed as readable streams.
	(child.stdout as Socket | null)?.unref();
	(child.stderr as Socket | null)?.unref();

	return task;
}

/** Find a task by id, including tasks started in an earlier session. */
export function findTask(id: string, agentDir: string): BackgroundTask | undefined {
	const known = tasks.get(id);
	if (known) return known;

	const metadataPath = join(taskDirectory(agentDir), `${id}.json`);
	if (!existsSync(metadataPath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(metadataPath, "utf-8")) as BackgroundTask;
		// A task that was still running when the session ended is no longer tracked.
		return { ...parsed, state: parsed.state === "running" ? "unknown" : parsed.state };
	} catch {
		return undefined;
	}
}

/** All the tasks started in this session. */
export function listTasks(): BackgroundTask[] {
	return [...tasks.values()];
}

/** The last lines of a task's output. */
export function readTaskOutput(task: BackgroundTask, tailLines: number): string[] {
	if (!existsSync(task.logPath)) return [];
	const content = readFileSync(task.logPath, "utf-8");
	const lines = content.split(/\r?\n/);
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines.slice(Math.max(0, lines.length - tailLines));
}

/** Stop a running task. */
export function stopTask(id: string, agentDir: string): BackgroundTask | undefined {
	const task = findTask(id, agentDir);
	if (!task) return undefined;
	if (task.state !== "running") return task;
	if (task.pid) killProcessTree(task.pid);
	task.state = "stopped";
	writeMetadata(task, agentDir);
	return task;
}

/** Stop every task that is still running. */
export function stopAllTasks(agentDir: string): void {
	for (const task of listTasks()) {
		stopTask(task.id, agentDir);
	}
}
