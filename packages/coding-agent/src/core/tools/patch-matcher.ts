/**
 * Line-based matching and application for update chunks in a patch.
 */

import { shortenLine } from "../../utils/text.ts";
import { applyEditsToNormalizedContent, type TextReplacement } from "./edit-diff.ts";
import type { PatchChunk } from "./patch-format.ts";

/** The result of applying update chunks to normalized file content. */
export type PatchChunkApplication =
	| { status: "success"; replacements: TextReplacement[]; newContent: string }
	| { status: "error"; message: string };

interface SourceLine {
	text: string;
	start: number;
	end: number;
	hasNewline: boolean;
}

type LineComparator = (actual: string, expected: string) => boolean;

const HINT_LINE_COUNT = 12;

function buildSourceLines(content: string): SourceLine[] {
	if (content.length === 0) return [];
	const parts = content.split("\n");
	const endsWithNewline = content.endsWith("\n");
	const count = endsWithNewline ? parts.length - 1 : parts.length;
	const lines: SourceLine[] = [];
	let offset = 0;
	for (let index = 0; index < count; index++) {
		const text = parts[index];
		const hasNewline = endsWithNewline || index < count - 1;
		const end = offset + text.length + (hasNewline ? 1 : 0);
		lines.push({ text, start: offset, end, hasNewline });
		offset = end;
	}
	return lines;
}

function normalizeUnicodeTrim(value: string): string {
	return value
		.normalize("NFKC")
		.replace(/[‘’‚‛]/g, "'")
		.replace(/[“”„‟]/g, '"')
		.replace(/[‐‑‒–—―−]/g, "-")
		.replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
		.trim();
}

const compareExact: LineComparator = (actual, expected) => actual === expected;
const compareUnicodeTrim: LineComparator = (actual, expected) =>
	normalizeUnicodeTrim(actual) === normalizeUnicodeTrim(expected);
const compareTrailingWhitespace: LineComparator = (actual, expected) => actual.trimEnd() === expected.trimEnd();

const comparators: LineComparator[] = [compareExact, compareUnicodeTrim, compareTrailingWhitespace];

function matchesAt(lines: SourceLine[], expected: string[], offset: number, compare: LineComparator): boolean {
	return expected.every((line, index) => compare(lines[offset + index].text, line));
}

function findLine(lines: SourceLine[], expected: string, start: number): number {
	for (const compare of comparators) {
		for (let offset = start; offset < lines.length; offset++) {
			if (compare(lines[offset].text, expected)) return offset;
		}
	}
	return -1;
}

function findOldLines(lines: SourceLine[], expected: string[], start: number, endOfFile: boolean): number {
	if (endOfFile) {
		const offset = lines.length - expected.length;
		if (offset < start) return -1;
		for (const compare of comparators) {
			if (matchesAt(lines, expected, offset, compare)) return offset;
		}
		return -1;
	}

	for (const compare of comparators) {
		for (let offset = start; offset <= lines.length - expected.length; offset++) {
			if (matchesAt(lines, expected, offset, compare)) return offset;
		}
	}
	return -1;
}

function replacementText(lines: string[], hasTrailingNewline: boolean): string {
	if (lines.length === 0) return "";
	return lines.join("\n") + (hasTrailingNewline ? "\n" : "");
}

function createTextReplacement(path: string, sourceText: string, newText: string, matchIndex: number): TextReplacement {
	// Use the edit pipeline for each isolated matched region so replacement offsets and
	// no-change semantics stay aligned with the edit tool.
	const applied = applyEditsToNormalizedContent(sourceText, [{ oldText: sourceText, newText }], path);
	const replacement = applied.replacements[0];
	if (!replacement) {
		throw new Error(`Could not build a replacement for ${path}.`);
	}
	return {
		matchIndex: matchIndex + replacement.matchIndex,
		matchLength: replacement.matchLength,
		newText: replacement.newText,
	};
}

function applyReplacements(content: string, replacements: TextReplacement[]): string {
	let result = content;
	for (let index = replacements.length - 1; index >= 0; index--) {
		const replacement = replacements[index];
		result =
			result.slice(0, replacement.matchIndex) +
			replacement.newText +
			result.slice(replacement.matchIndex + replacement.matchLength);
	}
	return result;
}

function lineKey(value: string): string {
	return normalizeUnicodeTrim(value).replace(/\s+/g, " ");
}

function sequenceDistance(left: string[], right: string[]): number {
	const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
	for (let leftIndex = 1; leftIndex <= left.length; leftIndex++) {
		const current = [leftIndex];
		for (let rightIndex = 1; rightIndex <= right.length; rightIndex++) {
			const substitution = previous[rightIndex - 1] + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1);
			current[rightIndex] = Math.min(previous[rightIndex] + 1, current[rightIndex - 1] + 1, substitution);
		}
		for (let index = 0; index < current.length; index++) previous[index] = current[index];
	}
	return previous[right.length];
}

function findClosestLines(path: string, sourceLines: SourceLine[], expected: string[]): string | undefined {
	if (sourceLines.length === 0 || expected.length === 0) return undefined;

	const sourceKeys = sourceLines.map((line) => lineKey(line.text));
	const expectedKeys = expected.map(lineKey);
	const positions = new Map<string, number[]>();
	for (let index = 0; index < sourceKeys.length; index++) {
		const key = sourceKeys[index];
		const found = positions.get(key);
		if (found) found.push(index);
		else positions.set(key, [index]);
	}

	const votes = new Map<number, number>();
	let wanted = 0;
	for (let expectedIndex = 0; expectedIndex < expectedKeys.length; expectedIndex++) {
		const key = expectedKeys[expectedIndex];
		if (!/[\p{L}\p{N}]/u.test(key)) continue;
		wanted++;
		for (const sourceIndex of positions.get(key) ?? []) {
			const candidate = sourceIndex - expectedIndex;
			votes.set(candidate, (votes.get(candidate) ?? 0) + 1);
		}
	}

	let from: number | undefined;
	let to: number | undefined;
	if (wanted > 0) {
		let bestCandidate = 0;
		let bestVotes = 0;
		for (const [candidate, count] of votes) {
			if (count > bestVotes) {
				bestCandidate = candidate;
				bestVotes = count;
			}
		}
		if (bestVotes > 0 && bestVotes * 2 >= wanted) {
			const matched: number[] = [];
			for (let expectedIndex = 0; expectedIndex < expectedKeys.length; expectedIndex++) {
				const sourceIndex = bestCandidate + expectedIndex;
				if (
					sourceIndex >= 0 &&
					sourceIndex < sourceKeys.length &&
					sourceKeys[sourceIndex] === expectedKeys[expectedIndex]
				) {
					matched.push(sourceIndex);
				}
			}
			if (matched.length > 0) {
				from = matched[0];
				to = Math.min(matched.at(-1)! + 1, from + HINT_LINE_COUNT);
			}
		}
	}

	if (from === undefined || to === undefined) {
		const windowLength = Math.min(expectedKeys.length, sourceKeys.length);
		if (windowLength === 0) return undefined;
		let bestStart = 0;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (let start = 0; start <= sourceKeys.length - windowLength; start++) {
			const distance = sequenceDistance(expectedKeys, sourceKeys.slice(start, start + windowLength));
			if (distance < bestDistance) {
				bestDistance = distance;
				bestStart = start;
			}
		}
		from = bestStart;
		to = Math.min(sourceKeys.length, from + HINT_LINE_COUNT);
	}

	const lines: string[] = [`Closest lines in ${path}:`];
	for (let index = from; index < to; index++) {
		const text = sourceLines[index].text;
		lines.push(`${path}:${index + 1}: ${shortenLine(text)}`);
	}
	return lines.join("\n");
}

function chunkError(
	chunkIndex: number,
	path: string,
	reason: string,
	sourceLines: SourceLine[],
	expected: string[],
): PatchChunkApplication {
	const hint = findClosestLines(path, sourceLines, expected);
	const message =
		`Could not apply chunk ${chunkIndex + 1} to ${path}. ${reason} ` +
		"Read the file and update the patch with the current text." +
		(hint ? `\n\n${hint}` : "");
	return { status: "error", message };
}

/** Apply ordered update chunks to LF-normalized file content. */
export function applyPatchChunks(content: string, path: string, chunks: PatchChunk[]): PatchChunkApplication {
	const sourceLines = buildSourceLines(content);
	const replacements: TextReplacement[] = [];
	const lastInsertionByOffset = new Map<number, TextReplacement>();
	let cursor = 0;

	for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
		const chunk = chunks[chunkIndex];
		let searchStart = cursor;

		if (chunk.context !== undefined) {
			const contextIndex = findLine(sourceLines, chunk.context, cursor);
			if (contextIndex === -1) {
				return chunkError(chunkIndex, path, `The context '${chunk.context}' was not found.`, sourceLines, [
					chunk.context,
				]);
			}
			searchStart = contextIndex + 1;
		}

		if (chunk.oldLines.length === 0) {
			const insertionIndex = chunk.endOfFile
				? sourceLines.length
				: chunk.context !== undefined
					? searchStart
					: chunkIndex === 0
						? sourceLines.length
						: cursor;
			const offset = insertionIndex < sourceLines.length ? sourceLines[insertionIndex].start : content.length;
			const hasTrailingNewline = insertionIndex < sourceLines.length || content.endsWith("\n");
			const needsSeparator = insertionIndex === sourceLines.length && content.length > 0 && !hasTrailingNewline;
			const newText = `${needsSeparator ? "\n" : ""}${replacementText(chunk.newLines, hasTrailingNewline)}`;
			if (newText !== "") {
				const replacement: TextReplacement = { matchIndex: offset, matchLength: 0, newText };
				const previousInsertion = lastInsertionByOffset.get(offset);
				if (previousInsertion && content.length === 0) previousInsertion.newText += "\n";
				replacements.push(replacement);
				lastInsertionByOffset.set(offset, replacement);
			}
			cursor = insertionIndex;
			continue;
		}

		const matchIndex = findOldLines(sourceLines, chunk.oldLines, searchStart, chunk.endOfFile);
		if (matchIndex === -1) {
			const reason = chunk.endOfFile
				? "The expected lines must match at the end of the file."
				: "The expected lines were not found.";
			return chunkError(chunkIndex, path, reason, sourceLines, chunk.oldLines);
		}

		const firstLine = sourceLines[matchIndex];
		const lastLine = sourceLines[matchIndex + chunk.oldLines.length - 1];
		const sourceText = content.slice(firstLine.start, lastLine.end);
		const newText = replacementText(chunk.newLines, lastLine.hasNewline);
		if (sourceText !== newText) {
			replacements.push(createTextReplacement(path, sourceText, newText, firstLine.start));
		}
		cursor = matchIndex + chunk.oldLines.length;
	}

	replacements.sort((left, right) => left.matchIndex - right.matchIndex);
	for (let index = 1; index < replacements.length; index++) {
		const previous = replacements[index - 1];
		const current = replacements[index];
		if (previous.matchIndex + previous.matchLength > current.matchIndex) {
			return {
				status: "error",
				message: `Could not apply patch to ${path}. Its chunks overlap; combine them into one chunk.`,
			};
		}
	}

	return {
		status: "success",
		replacements,
		newContent: applyReplacements(content, replacements),
	};
}
