/**
 * The child's side of the parent channel.
 *
 * Only a background subagent has a parent, and the parent marks it with `SAMANTHA_PARENT_IPC=1`.
 * In every other session this extension registers nothing, so the tools never show up in a
 * session that has nobody to talk to.
 *
 *   notify_parent(message)  tell the parent something, without waiting for an answer
 *   query_parent(question)  ask the parent something and wait for its answer
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ChildMessenger, type IpcEndpoint } from "../subagent/messaging.ts";

/** Whether this process is a background subagent with a parent listening. */
function hasParent(): boolean {
	return process.env.SAMANTHA_PARENT_IPC === "1" && typeof process.send === "function";
}

/** The IPC endpoint of a child process. */
function processEndpoint(): IpcEndpoint {
	return {
		connected: process.connected,
		send: (message, callback) => process.send!(message, callback ?? (() => {})),
		on: (event, listener) => process.on(event, listener),
	};
}

export default function parentMessagingExtension(pi: ExtensionAPI): void {
	if (!hasParent()) return;

	const messenger = new ChildMessenger(processEndpoint());
	pi.on("session_shutdown", () => {
		messenger.close();
	});

	// The parent can redirect the child while it works. The instruction arrives as a steer, so it
	// reaches the child at its next turn boundary instead of interrupting a tool call.
	messenger.onSteer((message) => {
		pi.sendMessage(
			{
				customType: "samantha-parent-steer",
				content: `The parent says:\n${message}`,
				display: true,
			},
			{ deliverAs: "steer" },
		);
	});

	pi.registerTool({
		name: "notify_parent",
		label: "Notify parent",
		description:
			"Tell the parent agent something it should know, without waiting for an answer. Use it for a finding, a blocker, or a decision you made. The parent reads it at its next turn boundary.",
		parameters: Type.Object({
			message: Type.String({ description: "What the parent should know, in a few lines" }),
		}),
		async execute(_toolCallId, params) {
			try {
				await messenger.notify(params.message);
				return { content: [{ type: "text", text: "The parent was notified." }], details: {} };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text", text: `Could not notify the parent: ${message}` }],
					details: {},
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "query_parent",
		label: "Query parent",
		description:
			"Ask the parent agent a question and wait for its answer. Use it when you are blocked on a decision the parent has to make. The answer may take a while: keep working on what does not depend on it.",
		parameters: Type.Object({
			question: Type.String({ description: "The question for the parent" }),
		}),
		async execute(_toolCallId, params) {
			try {
				const answer = await messenger.query(params.question);
				return { content: [{ type: "text", text: `The parent answered: ${answer}` }], details: {} };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text", text: `The parent did not answer: ${message}` }],
					details: {},
					isError: true,
				};
			}
		},
	});
}
