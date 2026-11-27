/**
 * Built-in tool for applying OpenCode-style patches to files.
 */

import { constants } from "node:fs";
import {
	access as fsAccess,
	mkdir as fsMkdir,
	readFile as fsReadFile,
	unlink as fsUnlink,
	writeFile as fsWriteFile,
} from "node:fs/promises";
import { dirname } from "node:path";
import { type Static, Type } from "typebox";
import { splitBom } from "../../utils/text.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { applyReplacementsToOriginal, type EditDiff, generateEditDiff, normalizeToLF } from "./edit-diff.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";
import { type PatchHunk, parsePatch } from "./patch-format.ts";
import { applyPatchChunks } from "./patch-matcher.ts";
import { resolveToCwd } from "./path-utils.ts";
import { type EditRenderState, editRenderers } from "./renderers/edit.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";

const patchSchema = Type.Object(
	{
		patch: Type.String({
			description:
				"Patch text in OpenCode format. Example:\n*** Begin Patch\n*** Update File: src/example.ts\n@@\n-old line\n+new line\n*** End Patch",
		}),
	},
	{},
);

/** Model-facing guidance for using the patch tool. */
export const patchToolSystemPromptContribution = {
	snippet: "Apply structured patches that add, update, move, or delete files",
	guidelines: [
		"Use patch when one operation changes several files or a file needs multiple structured chunks.",
		"Read every file before updating it. Update chunks must match the current file content.",
		"Use one update chunk per changed region and include enough context to identify the intended location.",
		"Use '*** End of File' when a chunk must match the end of the file.",
		"Prefer edit for one small targeted replacement in one file.",
	],
} as const;

/** Validated arguments for the patch tool. */
export type PatchToolInput = Static<typeof patchSchema>;

/** Diff details returned by the patch tool. */
export interface PatchToolDetails {
	/** Display-oriented diff of all changes made. */
	diff: string;
	/** Standard unified patch of all changes made. */
	patch: string;
	/** Line number of the first change in the first changed file. */
	firstChangedLine?: number;
}

/** Pluggable filesystem operations for the patch tool. */
export interface PatchOperations {
	/** Whether a path exists. */
	exists: (absolutePath: string) => Promise<boolean>;
	/** Read file contents as a Buffer. */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/** Write UTF-8 content to a file. */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/** Delete a file. */
	deleteFile: (absolutePath: string) => Promise<void>;
	/** Create a directory and its parents. */
	mkdir: (absolutePath: string) => Promise<void>;
}

/** Options for the patch tool. */
export interface PatchToolOptions {
	/** Custom operations for file editing. Default: local filesystem. */
	operations?: PatchOperations;
}

const defaultPatchOperations: PatchOperations = {
	exists: async (path) => {
		try {
			await fsAccess(path, constants.F_OK);
			return true;
		} catch (error: unknown) {
			if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
				return false;
			}
			throw error;
		}
	},
	readFile: (path) => fsReadFile(path),
	writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
	deleteFile: (path) => fsUnlink(path),
	mkdir: (path) => fsMkdir(path, { recursive: true }).then(() => {}),
};

interface PatchChange {
	displayPath: string;
	kind: "added" | "deleted" | "updated" | "moved";
	chunkCount: number;
	diff: EditDiff;
}

interface PatchOperationContext {
	cwd: string;
	operations: PatchOperations;
	signal?: AbortSignal;
}

function preparePatchArguments(input: unknown): PatchToolInput {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		return input as PatchToolInput;
	}
	const args = input as Record<string, unknown>;
	if (typeof args.patch === "string") return { patch: args.patch };
	if (typeof args.input === "string") return { patch: args.input };
	return args as PatchToolInput;
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new Error("Operation aborted");
}

function errorDetails(error: unknown): string {
	return error instanceof Error && "code" in error ? `Error code: ${error.code}` : String(error);
}

async function withQueuedPaths<T>(paths: string[], operation: () => Promise<T>): Promise<T> {
	const uniquePaths = [...new Set(paths)].sort();
	const firstPath = uniquePaths[0];
	if (firstPath === undefined) return operation();
	return withFileMutationQueue(firstPath, () => withQueuedPaths(uniquePaths.slice(1), operation));
}

function buildDetails(changes: PatchChange[]): PatchToolDetails {
	const firstChangedLine = changes.find((change) => change.diff.firstChangedLine !== undefined)?.diff.firstChangedLine;
	return {
		diff: changes
			.map((change) => change.diff.diff)
			.filter((diff) => diff.length > 0)
			.join("\n"),
		patch: changes
			.map((change) => change.diff.patch)
			.filter((patch) => patch.length > 0)
			.join("\n"),
		firstChangedLine,
	};
}

function describeChange(change: PatchChange): string {
	if (change.kind === "added") return `${change.displayPath} (added)`;
	if (change.kind === "deleted") return `${change.displayPath} (deleted)`;
	if (change.kind === "moved") {
		return `${change.displayPath} (${change.chunkCount} chunk${change.chunkCount === 1 ? "" : "s"}, moved)`;
	}
	return `${change.displayPath} (${change.chunkCount} chunk${change.chunkCount === 1 ? "" : "s"})`;
}

async function applyAddHunk(
	hunk: Extract<PatchHunk, { type: "add" }>,
	context: PatchOperationContext,
): Promise<PatchChange> {
	const absolutePath = resolveToCwd(hunk.path, context.cwd);
	return withQueuedPaths([absolutePath], async () => {
		throwIfAborted(context.signal);
		if (await context.operations.exists(absolutePath)) {
			throw new Error(`Could not add file ${hunk.path}: the file already exists.`);
		}
		throwIfAborted(context.signal);

		try {
			await context.operations.mkdir(dirname(absolutePath));
		} catch (error: unknown) {
			throw new Error(`Could not add file ${hunk.path}. ${errorDetails(error)}.`);
		}
		throwIfAborted(context.signal);

		const diff =
			hunk.content.length === 0
				? { diff: "", patch: "", firstChangedLine: undefined }
				: generateEditDiff(hunk.path, "", hunk.content, [{ matchIndex: 0, matchLength: 0, newText: hunk.content }]);
		throwIfAborted(context.signal);

		try {
			await context.operations.writeFile(absolutePath, hunk.content);
		} catch (error: unknown) {
			throw new Error(`Could not add file ${hunk.path}. ${errorDetails(error)}.`);
		}
		throwIfAborted(context.signal);
		return { displayPath: hunk.path, kind: "added", chunkCount: 0, diff };
	});
}

async function applyDeleteHunk(
	hunk: Extract<PatchHunk, { type: "delete" }>,
	context: PatchOperationContext,
): Promise<PatchChange> {
	const absolutePath = resolveToCwd(hunk.path, context.cwd);
	return withQueuedPaths([absolutePath], async () => {
		throwIfAborted(context.signal);
		if (!(await context.operations.exists(absolutePath))) {
			throw new Error(`Could not delete file ${hunk.path}: the file does not exist.`);
		}
		throwIfAborted(context.signal);

		let content: string;
		try {
			const buffer = await context.operations.readFile(absolutePath);
			content = splitBom(buffer.toString("utf-8")).text;
		} catch (error: unknown) {
			throw new Error(`Could not delete file ${hunk.path}. ${errorDetails(error)}.`);
		}
		throwIfAborted(context.signal);

		const diff = generateEditDiff(hunk.path, content, "", [
			{ matchIndex: 0, matchLength: content.length, newText: "" },
		]);
		throwIfAborted(context.signal);

		try {
			await context.operations.deleteFile(absolutePath);
		} catch (error: unknown) {
			throw new Error(`Could not delete file ${hunk.path}. ${errorDetails(error)}.`);
		}
		throwIfAborted(context.signal);
		return { displayPath: hunk.path, kind: "deleted", chunkCount: 0, diff };
	});
}

async function applyUpdateHunk(
	hunk: Extract<PatchHunk, { type: "update" }>,
	context: PatchOperationContext,
): Promise<PatchChange> {
	const sourcePath = resolveToCwd(hunk.path, context.cwd);
	const destinationPath = hunk.movePath ? resolveToCwd(hunk.movePath, context.cwd) : undefined;
	if (destinationPath && destinationPath === sourcePath) {
		throw new Error(`Could not move ${hunk.path}: the move destination is the same file.`);
	}
	const affectedPaths = destinationPath ? [sourcePath, destinationPath] : [sourcePath];

	return withQueuedPaths(affectedPaths, async () => {
		throwIfAborted(context.signal);
		if (!(await context.operations.exists(sourcePath))) {
			throw new Error(`Could not update file ${hunk.path}: the file does not exist.`);
		}
		if (destinationPath && (await context.operations.exists(destinationPath))) {
			throw new Error(`Could not move ${hunk.path} to ${hunk.movePath}: the destination already exists.`);
		}
		throwIfAborted(context.signal);

		let rawContent: string;
		try {
			const buffer = await context.operations.readFile(sourcePath);
			rawContent = buffer.toString("utf-8");
		} catch (error: unknown) {
			throw new Error(`Could not update file ${hunk.path}. ${errorDetails(error)}.`);
		}
		throwIfAborted(context.signal);

		const { bom, text: content } = splitBom(rawContent);
		const normalizedContent = normalizeToLF(content);
		const applied = applyPatchChunks(normalizedContent, hunk.path, hunk.chunks);
		if (applied.status === "error") {
			throw new Error(applied.message);
		}
		if (applied.replacements.length === 0 && !destinationPath) {
			throw new Error(`Patch did not change ${hunk.path}.`);
		}
		throwIfAborted(context.signal);

		const finalContent =
			bom +
			(content === normalizedContent
				? applied.newContent
				: applyReplacementsToOriginal(content, applied.replacements));
		const diffPath = hunk.movePath ?? hunk.path;
		const diff = generateEditDiff(diffPath, normalizedContent, applied.newContent, applied.replacements);
		throwIfAborted(context.signal);

		if (destinationPath) {
			try {
				await context.operations.mkdir(dirname(destinationPath));
			} catch (error: unknown) {
				throw new Error(`Could not move ${hunk.path} to ${hunk.movePath}. ${errorDetails(error)}.`);
			}
			throwIfAborted(context.signal);
			try {
				await context.operations.writeFile(destinationPath, finalContent);
			} catch (error: unknown) {
				throw new Error(`Could not move ${hunk.path} to ${hunk.movePath}. ${errorDetails(error)}.`);
			}
			throwIfAborted(context.signal);
			try {
				await context.operations.deleteFile(sourcePath);
			} catch (error: unknown) {
				throw new Error(`Could not move ${hunk.path} to ${hunk.movePath}. ${errorDetails(error)}.`);
			}
		} else {
			try {
				await context.operations.writeFile(sourcePath, finalContent);
			} catch (error: unknown) {
				throw new Error(`Could not update file ${hunk.path}. ${errorDetails(error)}.`);
			}
		}
		throwIfAborted(context.signal);

		return {
			displayPath: destinationPath ? `${hunk.path} -> ${hunk.movePath}` : hunk.path,
			kind: destinationPath ? "moved" : "updated",
			chunkCount: hunk.chunks.length,
			diff,
		};
	});
}

/** Create the patch tool definition. */
export function createPatchToolDefinition(
	cwd: string,
	options?: PatchToolOptions,
): ToolDefinition<typeof patchSchema, PatchToolDetails, EditRenderState> {
	const operations = options?.operations ?? defaultPatchOperations;
	return {
		name: "patch",
		label: "patch",
		description:
			"Apply a structured patch that can add, update, move, or delete files. The patch must use '*** Begin Patch' and '*** End Patch' boundaries and contain Add File, Update File, or Delete File headers.",
		promptSnippet: patchToolSystemPromptContribution.snippet,
		promptGuidelines: [...patchToolSystemPromptContribution.guidelines],
		parameters: patchSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		renderShell: "self",
		prepareArguments: preparePatchArguments,
		async execute(_toolCallId, input: PatchToolInput, signal?: AbortSignal, _onUpdate?, ctx?: ExtensionContext) {
			throwIfAborted(signal);
			const parsed = parsePatch(input.patch);
			if (parsed.status === "error") {
				throw new Error(parsed.error.message);
			}
			if (parsed.hunks.length === 0) {
				throw new Error("Patch does not contain any file operations.");
			}

			const operationContext: PatchOperationContext = {
				cwd: ctx?.cwd || cwd,
				operations,
				signal,
			};
			const changes: PatchChange[] = [];
			for (const hunk of parsed.hunks) {
				throwIfAborted(signal);
				if (hunk.type === "add") changes.push(await applyAddHunk(hunk, operationContext));
				else if (hunk.type === "delete") changes.push(await applyDeleteHunk(hunk, operationContext));
				else changes.push(await applyUpdateHunk(hunk, operationContext));
			}

			return {
				content: [
					{
						type: "text",
						text: `Patched ${changes.length} file(s): ${changes.map(describeChange).join(", ")}`,
					},
				],
				details: buildDetails(changes),
			};
		},
		...editRenderers,
	};
}

/** Create the patch tool for direct use by the agent runtime. */
export function createPatchTool(
	cwd: string,
	options?: PatchToolOptions,
): TypeBoxAgentTool<typeof patchSchema, PatchToolDetails> {
	return wrapToolDefinition(createPatchToolDefinition(cwd, options));
}
