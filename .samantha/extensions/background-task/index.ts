/**
 * Background tasks.
 *
 * Long running commands, such as a dev server or a full test suite, keep running while the
 * agent works. The agent starts them and stops them when they are done.
 *
 *   background_task(command)   start a command in the background
 *   task_output(taskId)        read the output collected so far
 *   task_stop(taskId)          stop a running task
 *
 * The session is told when a task ends, so the agent does not have to poll for it: the
 * notification carries the last lines of the output and resumes the agent, the same way opencode
 * notifies the session when a background command finishes.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { findTask, onTaskExit, readTaskOutput, startTask, stopAllTasks, stopTask } from "./tasks.ts";

const DEFAULT_TAIL_LINES = 100;

const MESSAGE_TYPE = "samantha-background-task-finished";

/** A short description of a task's state. */
function describeState(task: { state: string; exitCode: number | undefined; signal: string | undefined }): string {
	if (task.state === "exited") {
		if (task.exitCode !== undefined) return `exited with code ${task.exitCode}`;
		if (task.signal) return `stopped by ${task.signal}`;
		return "exited";
	}
	return task.state;
}

export default function backgroundTaskExtension(pi: ExtensionAPI): void {
	// Tasks stopped because the session ends are not news for the agent.
	let shuttingDown = false;

	pi.registerMessageRenderer(MESSAGE_TYPE, (message, { expanded, outputPad }, theme) => {
		const details = message.details as { command?: string } | undefined;
		const title = details?.command ? `Background task finished: ${details.command}` : "Background task finished";
		const content = typeof message.content === "string" ? message.content : "";
		const body = expanded ? content : content.split("\n").slice(0, 4).join("\n");
		const box = new Box(outputPad, 1, (t) => theme.bg("customMessageBg", t));
		box.addChild(new Text(`${theme.fg("dim", title)}\n${body}`, 0, 0));
		return box;
	});

	const unsubscribe = onTaskExit((task) => {
		if (shuttingDown || task.state === "stopped") return;
		const lines = readTaskOutput(task, DEFAULT_TAIL_LINES);
		const header = [
			`Background task ${task.id} finished: ${describeState(task)}`,
			`Command: ${task.command}`,
			`Log: ${task.logPath}`,
			"",
		];
		try {
			// Other extensions can react to the end of a task, for example to notify the user.
			pi.events.emit("samantha:background_task_finished", {
				id: task.id,
				command: task.command,
				exitCode: task.exitCode,
			});
			pi.sendMessage(
				{
					customType: MESSAGE_TYPE,
					content: [
						...header,
						...lines,
						"",
						"This notification tells you the task ended. Do not poll for it again. Continue with the work that does not depend on it.",
					].join("\n"),
					display: true,
					details: { id: task.id, command: task.command, exitCode: task.exitCode },
				},
				{ triggerTurn: true },
			);
		} catch {
			// The session is gone (closed, replaced, or reloaded), so there is nobody left to
			// tell. The task itself is done either way.
			shuttingDown = true;
			unsubscribe();
		}
	});

	pi.registerTool({
		name: "background_task",
		label: "background_task",
		description:
			"Start a command in the background and keep it running while you work. Use it for dev servers, watch mode, long test suites, or any command that should not block the turn. Returns a task id: use task_output to read its output and task_stop to stop it.",
		promptSnippet: "Run a command in the background",
		promptGuidelines: [
			"Use background_task for commands that should keep running: dev servers, watch mode, long test suites.",
			"Use the bash tool instead for commands that finish quickly; background tasks keep running until you stop them or the session ends.",
			"You are notified when a background task ends, with the last lines of its output. Do not poll for completion: keep working on what does not depend on the result, and read the log with the read tool if you need more.",
			"Stop a task with task_stop when it is no longer needed.",
		],
		parameters: Type.Object({
			command: Type.String({ description: "Command to run in the background" }),
			cwd: Type.Optional(Type.String({ description: "Working directory (default: current directory)" })),
			description: Type.Optional(Type.String({ description: "What this task is for" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				const task = startTask(params.command, params.cwd ?? ctx.cwd, getAgentDir());
				const purpose = params.description ? ` (${params.description})` : "";
				return {
					content: [
						{
							type: "text",
							text: [
								`Started background task ${task.id}${purpose}.`,
								`Command: ${task.command}`,
								`Working directory: ${task.cwd}`,
								`Pid: ${task.pid ?? "unknown"}`,
								`Log: ${task.logPath}`,
								"",
								"Read its output with task_output and stop it with task_stop.",
							].join("\n"),
						},
					],
					details: { id: task.id, pid: task.pid, logPath: task.logPath },
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `Error: could not start the background task: ${error instanceof Error ? error.message : String(error)}`,
						},
					],
					isError: true,
					details: undefined,
				};
			}
		},
	});

	pi.registerTool({
		name: "task_output",
		label: "task_output",
		description:
			"Read the output a background task has produced so far, and whether it is still running. Use it after background_task, and to check whether a dev server or test run is done.",
		promptSnippet: "Read the output of a background task",
		promptGuidelines: [
			"Use task_output to see what a background task is doing while it runs, not to find out whether it ended: the session notifies you when it ends.",
			"The output is the last lines of the task log; the full log path is included for the file tools.",
		],
		parameters: Type.Object({
			taskId: Type.String({ description: "Id of the task, as returned by background_task" }),
			tailLines: Type.Optional(
				Type.Number({ description: `Number of lines to return (default ${DEFAULT_TAIL_LINES})` }),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const agentDir = getAgentDir();
			const task = findTask(params.taskId, agentDir);
			if (!task) {
				return {
					content: [{ type: "text", text: `Error: no background task with id ${params.taskId}.` }],
					isError: true,
					details: undefined,
				};
			}
			const lines = readTaskOutput(task, Math.max(1, Math.floor(params.tailLines ?? DEFAULT_TAIL_LINES)));
			const header = [
				`Task ${task.id}: ${describeState(task)}`,
				`Command: ${task.command}`,
				`Log: ${task.logPath}`,
				"",
			];
			return {
				content: [{ type: "text", text: [...header, ...lines].join("\n") }],
				details: { id: task.id, state: task.state, exitCode: task.exitCode, lines: lines.length },
			};
		},
	});

	pi.registerTool({
		name: "task_stop",
		label: "task_stop",
		description: "Stop a background task that is still running. Use it when the task is no longer needed.",
		promptSnippet: "Stop a running background task",
		promptGuidelines: [
			"Stop background tasks you started once they are no longer needed, so they do not keep running in the background.",
		],
		parameters: Type.Object({
			taskId: Type.String({ description: "Id of the task, as returned by background_task" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const agentDir = getAgentDir();
			const task = stopTask(params.taskId, agentDir);
			if (!task) {
				return {
					content: [{ type: "text", text: `Error: no background task with id ${params.taskId}.` }],
					isError: true,
					details: undefined,
				};
			}
			return {
				content: [
					{
						type: "text",
						text: `Task ${task.id} is ${describeState(task)}. Log: ${task.logPath}`,
					},
				],
				details: { id: task.id, state: task.state },
			};
		},
	});

	// Tasks do not outlive the session: they would keep running with nobody watching them.
	pi.on("session_shutdown", async () => {
		shuttingDown = true;
		unsubscribe();
		stopAllTasks(getAgentDir());
	});
}
