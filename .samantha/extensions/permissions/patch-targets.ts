/**
 * The file paths a patch names.
 *
 * The permission gate and the external-directory check both need to know which files a patch
 * touches, so the header parsing lives in one place.
 */

import type { PatchOperation } from "./types.ts";

/** One file operation of a patch. */
export interface PatchTarget {
	operation: PatchOperation;
	path: string;
}

/** Extract every file operation named by a patch. */
export function patchTargets(patchText: string): PatchTarget[] {
	const targets: PatchTarget[] = [];
	const headers: Array<{ operation: PatchOperation; pattern: RegExp }> = [
		{ operation: "add", pattern: /^[ \t]*\*\*\* Add File:[ \t]*([^\r\n]*?)[ \t]*$/gm },
		{ operation: "update", pattern: /^[ \t]*\*\*\* Update File:[ \t]*([^\r\n]*?)[ \t]*$/gm },
		{ operation: "delete", pattern: /^[ \t]*\*\*\* Delete File:[ \t]*([^\r\n]*?)[ \t]*$/gm },
		{ operation: "move", pattern: /^[ \t]*\*\*\* Move to:[ \t]*([^\r\n]*?)[ \t]*$/gm },
	];
	for (const header of headers) {
		for (const match of patchText.matchAll(header.pattern)) {
			if (match[1]) targets.push({ operation: header.operation, path: match[1] });
		}
	}
	return targets;
}

/** The patch text of a tool call, when the call is a patch. */
export function patchTextOf(input: Record<string, unknown>): string | undefined {
	if (typeof input.patch === "string") return input.patch;
	if (typeof input.input === "string") return input.input;
	return undefined;
}
