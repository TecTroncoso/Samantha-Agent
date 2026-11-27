/**
 * Todo extension.
 *
 * Stores the complete list in every tool result so branching a session restores
 * the list that belonged to that point in history. The prompt and task states
 * follow the Claude Code TodoWrite semantics: content, activeForm, and exactly
 * one in_progress item while work is underway.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type TodoStatus = "pending" | "in_progress" | "completed";

interface Todo {
	content: string;
	activeForm: string;
	status: TodoStatus;
}

interface TodoDetails {
	todos: Todo[];
}

const TodoParams = Type.Object({
	todos: Type.Array(
		Type.Object({
			content: Type.String({
				description:
					'Imperative form describing what needs to be done, for example "Run tests" or "Build the project".',
			}),
			activeForm: Type.String({
				description:
					'Present continuous form shown while the task runs, for example "Running tests" or "Building the project".',
			}),
			status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")]),
		}),
		{
			description:
				"The complete updated todo list. Always send every task, not only the changed ones. Exactly one task may be in_progress while work remains.",
		},
	),
});

const TODO_PROMPT = `Use this tool to create and manage a structured task list for the current coding session. The list helps the user track progress and keeps multi-step work from losing track of requirements.

## When to use this tool

Use it proactively when:
- A task needs three or more distinct steps.
- The work is non-trivial or requires planning.
- The user explicitly asks for a todo list.
- The user provides multiple tasks or requirements.
- You receive new instructions that change the scope of the work.

Skip it when:
- There is only one straightforward task.
- The task is trivial and tracking adds no value.
- The request is purely conversational or informational.

## Task states

- pending: not started.
- in_progress: currently being worked on. Exactly one task may be in_progress while work remains.
- completed: fully finished and verified.

Every task needs both forms:
- content: imperative, for example "Fix authentication bug".
- activeForm: present continuous, for example "Fixing authentication bug".

## Management rules

- Update the list in real time as work progresses.
- Mark a task completed immediately after finishing it; do not batch completions.
- Keep exactly one task in_progress while work remains.
- Complete the current task before starting another.
- Remove tasks that are no longer relevant.
- Only mark a task completed when it is fully done. Keep it in_progress when tests fail, the implementation is partial, or an error is unresolved.
- When blocked, add a new task that describes what must be resolved.

Always send the complete list. The tool replaces the previous list.`;

function reconstructState(ctx: ExtensionContext): Todo[] {
	let todos: Todo[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role !== "toolResult" || message.toolName !== "todo") continue;
		const details = message.details as TodoDetails | undefined;
		if (details && Array.isArray(details.todos)) todos = details.todos;
	}
	return todos;
}

function formatTodos(todos: Todo[]): string {
	if (todos.length === 0) return "No todos.";
	return todos
		.map((todo) => {
			const marker = todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[~]" : "[ ]";
			return `${marker} ${todo.content}`;
		})
		.join("\n");
}

export default function todoExtension(pi: ExtensionAPI): void {
	let todos: Todo[] = [];

	const updateStatus = (ctx: ExtensionContext): void => {
		if (todos.length === 0) {
			ctx.ui.setStatus("todo", undefined);
			return;
		}
		const done = todos.filter((todo) => todo.status === "completed").length;
		const active = todos.find((todo) => todo.status === "in_progress");
		ctx.ui.setStatus("todo", `todos ${done}/${todos.length}${active ? ` · ${active.activeForm}` : ""}`);
	};

	const sync = (ctx: ExtensionContext): void => {
		todos = reconstructState(ctx);
		updateStatus(ctx);
	};

	pi.on("session_start", async (_event, ctx) => sync(ctx));
	pi.on("session_tree", async (_event, ctx) => sync(ctx));

	pi.registerTool({
		name: "todo",
		label: "todo",
		description: TODO_PROMPT,
		promptSnippet: "Create and update the structured task list for the session",
		promptGuidelines: [
			"Use todo for tasks with three or more distinct steps, non-trivial work, or when the user provides multiple tasks. Do not use it for a single trivial task.",
			"Mark a todo in_progress before starting it and completed immediately after finishing it. Keep exactly one task in_progress while work remains.",
			"Send the complete todo list on every call; the tool replaces the previous list. Every task needs content (imperative) and activeForm (present continuous).",
		],
		parameters: TodoParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const next = params.todos.map((todo) => ({ ...todo }));
			const inProgress = next.filter((todo) => todo.status === "in_progress");
			let note = "";
			if (inProgress.length > 1) {
				const keep = inProgress[inProgress.length - 1];
				for (const todo of inProgress) {
					if (todo !== keep) todo.status = "pending";
				}
				note = " Note: only one task may be in_progress; the others were set back to pending.";
			}
			const empty = next.find((todo) => !todo.content.trim() || !todo.activeForm.trim());
			if (empty) {
				return {
					content: [
						{
							type: "text",
							text: "Error: every todo needs a non-empty content and activeForm.",
						},
					],
					details: { todos } as TodoDetails,
				};
			}
			todos = next;
			if (ctx) updateStatus(ctx);
			return {
				content: [{ type: "text", text: `${formatTodos(todos)}${note}` }],
				details: { todos: todos.map((todo) => ({ ...todo })) } as TodoDetails,
			};
		},
	});

	pi.registerCommand("todos", {
		description: "Show the current todo list",
		handler: async (_args, ctx) => {
			todos = reconstructState(ctx);
			ctx.ui.notify(formatTodos(todos), "info");
		},
	});
}
