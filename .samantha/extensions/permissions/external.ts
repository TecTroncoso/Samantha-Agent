/**
 * The paths a tool call reaches outside the project.
 *
 * The permission rules describe what a tool may do, but they do not say where the tool may work.
 * A command that runs in another directory, or a file read from another tree, leaves the project
 * the session was opened in, so the gate asks before it happens.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { patchTargets, patchTextOf } from "./patch-targets.ts";

/** One path the call reaches. */
export interface ExternalTarget {
	/** The absolute path. */
	path: string;
	/** Where the path came from, for the message the user reads. */
	source: string;
}

/** The tools that run a command in a working directory. */
const COMMAND_TOOLS = new Set(["bash", "powershell", "background_task"]);

/** The tools that work on one path. */
const PATH_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);

/** Split a command into the parts that are separated by a shell operator. */
function commandSegments(command: string): string[] {
	return command
		.split(/\r?\n|&&|\|\||[;|]/)
		.map((segment) => segment.trim())
		.filter((segment) => segment.length > 0);
}

/**
 * The directory a command changes to, when it does.
 *
 * The command is read as text, so a path built by a variable or a subshell is not found. The
 * check is a second line of defence, not the only one.
 */
export function changedDirectory(command: string, cwd: string): string | undefined {
	for (const segment of commandSegments(command)) {
		const match = /^cd\s+(.+)$/.exec(segment);
		if (!match) continue;
		const target = match[1].trim().replace(/^["']|["']$/g, "");
		if (target === "") continue;
		return isAbsolute(target) ? resolve(target) : resolve(cwd, target);
	}
	return undefined;
}

/** The paths of the files a patch names. */
function patchTargetsOf(input: Record<string, unknown>, cwd: string): ExternalTarget[] {
	const patchText = patchTextOf(input);
	if (patchText === undefined) return [];
	return patchTargets(patchText).map((target) => ({
		path: isAbsolute(target.path) ? resolve(target.path) : resolve(cwd, target.path),
		source: `${target.operation} in the patch`,
	}));
}

/** Every path the call reaches, with the place it came from. */
export function externalTargetsFor(event: ToolCallEvent, cwd: string): ExternalTarget[] {
	const input = event.input as Record<string, unknown>;

	if (event.toolName === "patch") return patchTargetsOf(input, cwd);

	if (COMMAND_TOOLS.has(event.toolName)) {
		const targets: ExternalTarget[] = [];
		if (typeof input.cwd === "string" && input.cwd.trim() !== "") {
			const directory = isAbsolute(input.cwd) ? resolve(input.cwd) : resolve(cwd, input.cwd);
			targets.push({ path: directory, source: "the working directory of the command" });
		}
		if (typeof input.command === "string") {
			const changed = changedDirectory(input.command, cwd);
			if (changed) targets.push({ path: changed, source: "the directory the command changes to" });
		}
		return targets;
	}

	if (PATH_TOOLS.has(event.toolName)) {
		const target = typeof input.path === "string" ? input.path : ".";
		return [{ path: isAbsolute(target) ? resolve(target) : resolve(cwd, target), source: "the path of the call" }];
	}

	return [];
}

/** Normalize a path for comparison. Windows paths do not care about the case. */
function comparable(path: string): string {
	const normalized = resolve(path).replace(/[\\/]+$/, "");
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** Whether a path belongs to one of the roots. */
export function isInsideRoots(path: string, roots: string[]): boolean {
	const target = comparable(path);
	return roots.some((root) => {
		const base = comparable(root);
		if (target === base) return true;
		const relativePath = relative(base, target);
		return (
			relativePath !== "" &&
			!relativePath.startsWith(`..${sep}`) &&
			relativePath !== ".." &&
			!isAbsolute(relativePath)
		);
	});
}
