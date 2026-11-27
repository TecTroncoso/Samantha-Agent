/**
 * Parser for the OpenCode-style patch format used by the patch tool.
 */

import { splitBom } from "../../utils/text.ts";

/** A parsed patch chunk with the lines it removes and adds. */
export interface PatchChunk {
	/** Lines that must exist before the chunk is applied. */
	oldLines: string[];
	/** Lines that replace the matched old lines. */
	newLines: string[];
	/** Optional text used to anchor the search for this chunk. */
	context?: string;
	/** Whether the chunk must match at the end of the file. */
	endOfFile: boolean;
}

/** One file operation in a parsed patch. */
export type PatchHunk =
	| { type: "add"; path: string; content: string }
	| { type: "delete"; path: string }
	| { type: "update"; path: string; movePath?: string; chunks: PatchChunk[] };

/** Details about a patch that could not be parsed. */
export interface PatchParseError {
	/** Actionable message describing the invalid patch. */
	message: string;
	/** One-based line number in the submitted patch, when known. */
	lineNumber?: number;
	/** The problematic patch line, when known. */
	line?: string;
}

/** The result of parsing a patch. */
export type PatchParseResult =
	| { status: "success"; hunks: PatchHunk[]; environmentId?: string }
	| { status: "error"; error: PatchParseError };

const BEGIN_PATCH = "*** Begin Patch";
const END_PATCH = "*** End Patch";
const ENVIRONMENT_PREFIX = "*** Environment ID:";
const ADD_FILE_PREFIX = "*** Add File:";
const DELETE_FILE_PREFIX = "*** Delete File:";
const UPDATE_FILE_PREFIX = "*** Update File:";
const MOVE_PREFIX = "*** Move to:";
const END_OF_FILE = "*** End of File";

function parseError(lineNumber: number, line: string, expected: string): PatchParseResult {
	return {
		status: "error",
		error: {
			message: `Invalid patch at line ${lineNumber}: '${line}'. ${expected}`,
			lineNumber,
			line,
		},
	};
}

function isFileHeader(line: string): boolean {
	return (
		line.startsWith(ADD_FILE_PREFIX) || line.startsWith(DELETE_FILE_PREFIX) || line.startsWith(UPDATE_FILE_PREFIX)
	);
}

function isBoundary(line: string): boolean {
	return line === END_PATCH || isFileHeader(line);
}

function parsePath(line: string, prefix: string, lineNumber: number): PatchParseResult | string {
	const path = line.slice(prefix.length).trim();
	if (!path) {
		return parseError(lineNumber, line, `Expected a non-empty file path after '${prefix.trim()}'.`);
	}
	return path;
}

function parseAdd(
	lines: string[],
	start: number,
	end: number,
	path: string,
): { content: string; next: number } | PatchParseResult {
	const content: string[] = [];
	let index = start;
	while (index < end && !isBoundary(lines[index].trim())) {
		const line = lines[index];
		if (!line.startsWith("+")) {
			return parseError(index + 1, line, `Every Add File line for '${path}' must start with '+'.`);
		}
		content.push(line.slice(1));
		index++;
	}
	return { content: content.join("\n"), next: index };
}

function parseUpdate(
	lines: string[],
	start: number,
	end: number,
	path: string,
	headerLineNumber: number,
): { chunks: PatchChunk[]; next: number } | PatchParseResult {
	const chunks: PatchChunk[] = [];
	let index = start;
	let afterEndOfFile = false;

	while (index < end) {
		const line = lines[index];
		const marker = line.trimEnd();

		if (afterEndOfFile) {
			if (line === "") {
				index++;
				continue;
			}
			if (marker === "@@" || marker.startsWith("@@ ")) {
				afterEndOfFile = false;
			} else if (isBoundary(marker)) {
				break;
			} else {
				return parseError(index + 1, line, "Expected another '@@' hunk marker after '*** End of File'.");
			}
		}

		if (marker === END_OF_FILE) {
			const chunk = chunks.at(-1);
			if (!chunk || (chunk.oldLines.length === 0 && chunk.newLines.length === 0)) {
				return parseError(index + 1, line, "An update chunk must contain lines before '*** End of File'.");
			}
			chunk.endOfFile = true;
			afterEndOfFile = true;
			index++;
			continue;
		}

		if (isBoundary(marker)) break;

		if (marker === "@@" || marker.startsWith("@@ ")) {
			const previous = chunks.at(-1);
			if (previous && previous.oldLines.length === 0 && previous.newLines.length === 0) {
				return parseError(
					index + 1,
					line,
					"The previous update chunk is empty. Add context, removed, or added lines before the next '@@'.",
				);
			}
			const context = marker === "@@" ? undefined : marker.slice(3).trim();
			chunks.push({ oldLines: [], newLines: [], context: context || undefined, endOfFile: false });
			index++;
			continue;
		}

		let chunk = chunks.at(-1);
		if (!chunk) {
			chunk = { oldLines: [], newLines: [], endOfFile: false };
			chunks.push(chunk);
		}

		if (line === "") {
			chunk.oldLines.push("");
			chunk.newLines.push("");
		} else if (line.startsWith(" ")) {
			const contextLine = line.slice(1);
			chunk.oldLines.push(contextLine);
			chunk.newLines.push(contextLine);
		} else if (line.startsWith("-")) {
			chunk.oldLines.push(line.slice(1));
		} else if (line.startsWith("+")) {
			chunk.newLines.push(line.slice(1));
		} else {
			return parseError(
				index + 1,
				line,
				"Every update line must start with ' ' (context), '-' (removed), or '+' (added).",
			);
		}
		index++;
	}

	if (chunks.length === 0) {
		return parseError(headerLineNumber, `*** Update File: ${path}`, "The update hunk is empty.");
	}
	const last = chunks.at(-1);
	if (!last || (last.oldLines.length === 0 && last.newLines.length === 0)) {
		return parseError(index + 1, lines[index] ?? END_PATCH, "The update chunk does not contain any lines.");
	}
	return { chunks, next: index };
}

/** Parse a patch into ordered file operations. */
export function parsePatch(patchText: string): PatchParseResult {
	const { text } = splitBom(patchText);
	const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
	let firstNonEmpty = -1;
	let lastNonEmpty = -1;
	for (let index = 0; index < lines.length; index++) {
		if (lines[index].trim() === "") continue;
		if (firstNonEmpty === -1) firstNonEmpty = index;
		lastNonEmpty = index;
	}

	if (firstNonEmpty === -1 || lines[firstNonEmpty].trim() !== BEGIN_PATCH) {
		return {
			status: "error",
			error: {
				message: `Invalid patch: the first non-empty line must be '${BEGIN_PATCH}'.`,
				lineNumber: firstNonEmpty === -1 ? 1 : firstNonEmpty + 1,
				line: lines[firstNonEmpty === -1 ? 0 : firstNonEmpty] ?? "",
			},
		};
	}
	if (lastNonEmpty <= firstNonEmpty || lines[lastNonEmpty].trim() !== END_PATCH) {
		return {
			status: "error",
			error: {
				message: `Invalid patch: the last non-empty line must be '${END_PATCH}'.`,
				lineNumber: lastNonEmpty === -1 ? lines.length : lastNonEmpty + 1,
				line: lines[lastNonEmpty === -1 ? lines.length - 1 : lastNonEmpty] ?? "",
			},
		};
	}
	const begin = firstNonEmpty;
	const end = lastNonEmpty;

	const hunks: PatchHunk[] = [];
	let index = begin + 1;
	let environmentId: string | undefined;

	if (index < end && lines[index].trim().startsWith(ENVIRONMENT_PREFIX)) {
		const line = lines[index];
		const value = line.trim().slice(ENVIRONMENT_PREFIX.length).trim();
		if (!value) {
			return parseError(index + 1, line, "The environment ID must not be empty.");
		}
		environmentId = value;
		index++;
	}

	while (index < end) {
		const line = lines[index];
		const header = line.trim();

		if (header.startsWith(ADD_FILE_PREFIX)) {
			const path = parsePath(header, ADD_FILE_PREFIX, index + 1);
			if (typeof path !== "string") return path;
			const parsed = parseAdd(lines, index + 1, end, path);
			if ("status" in parsed) return parsed;
			hunks.push({ type: "add", path, content: parsed.content });
			index = parsed.next;
			continue;
		}

		if (header.startsWith(DELETE_FILE_PREFIX)) {
			const path = parsePath(header, DELETE_FILE_PREFIX, index + 1);
			if (typeof path !== "string") return path;
			const nextLine = index + 1 < end ? lines[index + 1].trim() : undefined;
			if (nextLine !== undefined && !isBoundary(nextLine)) {
				return parseError(index + 2, lines[index + 1], `Delete File '${path}' cannot contain body lines.`);
			}
			hunks.push({ type: "delete", path });
			index++;
			continue;
		}

		if (header.startsWith(UPDATE_FILE_PREFIX)) {
			const path = parsePath(header, UPDATE_FILE_PREFIX, index + 1);
			if (typeof path !== "string") return path;
			let bodyStart = index + 1;
			let movePath: string | undefined;
			if (bodyStart < end && lines[bodyStart].trim().startsWith(MOVE_PREFIX)) {
				const moveLine = lines[bodyStart].trim();
				movePath = moveLine.slice(MOVE_PREFIX.length).trim();
				if (!movePath) {
					return parseError(bodyStart + 1, moveLine, "The move destination must not be empty.");
				}
				bodyStart++;
			}
			const parsed = parseUpdate(lines, bodyStart, end, path, index + 1);
			if ("status" in parsed) return parsed;
			hunks.push({ type: "update", path, movePath, chunks: parsed.chunks });
			index = parsed.next;
			continue;
		}

		return parseError(
			index + 1,
			header,
			`Expected a file header such as '${ADD_FILE_PREFIX} path', '${UPDATE_FILE_PREFIX} path', or '${DELETE_FILE_PREFIX} path'.`,
		);
	}

	return environmentId === undefined ? { status: "success", hunks } : { status: "success", hunks, environmentId };
}
