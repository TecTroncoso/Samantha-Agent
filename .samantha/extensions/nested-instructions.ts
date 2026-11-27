/**
 * Nested instructions.
 *
 * The core loads the instruction file of the working directory and of its ancestors when the
 * session starts. A directory further down the tree can have its own AGENTS.md, and those
 * instructions apply to the files under it, but the agent never saw them.
 *
 * This extension watches the reads and sends the instruction file of the directory that was
 * entered as a message of the conversation, the same way opencode injects the instructions it
 * discovers while the session runs.
 */
import { readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

const MESSAGE_TYPE = "samantha-nested-instructions";

/** The instruction files of a directory, in the order the core prefers them. */
const CANDIDATES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/** The instruction file of a directory, when it has one. */
function findInstructionFile(dir: string): string | undefined {
	for (const name of CANDIDATES) {
		const candidate = join(dir, name);
		try {
			if (statSync(candidate).isFile()) return candidate;
		} catch {
			// The file does not exist; the next name is tried.
		}
	}
	return undefined;
}

/** Whether a path is below another one. Windows paths are compared without case. */
function isBelow(root: string, candidate: string): boolean {
	const normalize = (value: string): string => (process.platform === "win32" ? value.toLowerCase() : value);
	return normalize(candidate).startsWith(`${normalize(root)}${sep}`);
}

/** Read a file without the byte order mark the core strips too. */
function readInstructions(path: string): string | undefined {
	try {
		const content = readFileSync(path, "utf-8");
		return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
	} catch {
		return undefined;
	}
}

export default function nestedInstructionsExtension(pi: ExtensionAPI): void {
	// The files already sent, so a file read twice does not repeat its instructions.
	const sent = new Set<string>();

	pi.registerMessageRenderer(MESSAGE_TYPE, (message, { expanded, outputPad }, theme) => {
		const details = message.details as { path?: string } | undefined;
		const title = details?.path ? `Instructions from ${details.path}` : "Instructions";
		const content = typeof message.content === "string" ? message.content : "";
		const body = expanded ? content : content.split("\n").slice(0, 3).join("\n");
		const box = new Box(outputPad, 1, (t) => theme.bg("customMessageBg", t));
		box.addChild(new Text(`${theme.fg("dim", title)}\n${body}`, 0, 0));
		return box;
	});

	pi.on("tool_call", async (event, ctx) => {
		// A file read enters the directory of the file; a listing enters the directory itself.
		if (!isToolCallEventType("read", event) && !isToolCallEventType("ls", event)) return;

		const rawPath = event.input.path;
		if (!rawPath) return;

		const root = resolve(ctx.cwd);
		const target = resolve(root, rawPath);
		// A file outside the project has no instruction files of ours to discover.
		if (!isBelow(root, target)) return;

		let current = isToolCallEventType("ls", event) ? target : dirname(target);
		while (current !== root && isBelow(root, current)) {
			const instructionFile = findInstructionFile(current);
			if (instructionFile && !sent.has(instructionFile)) {
				const content = readInstructions(instructionFile);
				if (content !== undefined) {
					sent.add(instructionFile);
					const shown = relative(root, instructionFile) || instructionFile;
					pi.sendMessage(
						{
							customType: MESSAGE_TYPE,
							content: `Instructions from ${shown}:\n\n${content}`,
							display: true,
							details: { path: shown },
						},
						{ deliverAs: "steer" },
					);
				}
			}
			current = dirname(current);
		}
	});
}
