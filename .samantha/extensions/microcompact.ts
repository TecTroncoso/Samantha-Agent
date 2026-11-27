/**
 * Microcompaction.
 *
 * Long sessions fill up with tool results: file reads, command output, search hits. Claude Code
 * drops the stale ones while the session keeps running. This extension does the same, but only
 * rewrites what goes into the request: the transcript on disk stays intact, so nothing is lost.
 *
 * Tool results are replaced, never removed, so every tool call keeps its matching result.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Total characters of tool result content allowed in the prompt before pruning starts. */
const TOOL_RESULT_BUDGET_CHARS = 60_000;

/** Tool results that are always kept intact, newest first. */
const KEEP_RECENT_TOOL_RESULTS = 3;

function isToolResult(message: AgentMessage): message is ToolResultMessage {
	return message.role === "toolResult";
}

/** Characters of the result that reach the model: text only, images are left alone. */
function contentChars(message: ToolResultMessage): number {
	return message.content.reduce((total, part) => total + (part.type === "text" ? part.text.length : 0), 0);
}

/**
 * Replace the content of older tool results with a placeholder until the remaining tool result
 * content fits the budget. Returns the original array when nothing needs to change.
 */
export function pruneToolResults(
	messages: AgentMessage[],
	budgetChars = TOOL_RESULT_BUDGET_CHARS,
	keepRecent = KEEP_RECENT_TOOL_RESULTS,
): AgentMessage[] {
	const toolResults = messages.filter(isToolResult);
	if (toolResults.length === 0) return messages;

	let total = 0;
	for (const result of toolResults) total += contentChars(result);
	if (total <= budgetChars) return messages;

	// Oldest results are pruned first; the newest ones stay readable.
	const prunable = toolResults.slice(0, Math.max(0, toolResults.length - keepRecent));
	const replaced = new Set<AgentMessage>();
	let remaining = total;

	for (const result of prunable) {
		if (remaining <= budgetChars) break;
		const chars = contentChars(result);
		if (chars === 0) continue;
		remaining -= chars;
		replaced.add(result);
	}

	if (replaced.size === 0) return messages;

	return messages.map((message) => {
		if (!replaced.has(message) || !isToolResult(message)) return message;
		const size = contentChars(message);
		return {
			...message,
			content: [
				{
					type: "text",
					text: `[${message.toolName} output removed to save context: ${size} characters]`,
				},
			],
		};
	});
}

export default function microcompactExtension(pi: ExtensionAPI): void {
	pi.on("context", async (event) => {
		const pruned = pruneToolResults(event.messages);
		return pruned === event.messages ? undefined : { messages: pruned };
	});
}
