/**
 * Formatting for language-server results.
 *
 * The model receives concise, path-oriented text instead of raw JSON. The raw
 * result is still kept in the tool details for callers that need it.
 */

import { displayPath } from "./config.ts";
import { filePathFromUri } from "./manager.ts";
import {
	isRecord,
	type LspDiagnostic,
	type LspOperationResult,
	type LspRange,
	readNumber,
	readString,
} from "./types.ts";

/** The largest text returned to the model from one operation. */
const MAX_RESULT_CHARS = 100_000;

/** Format one language-server operation for the model. */
export function formatOperationResult(result: LspOperationResult, root: string): string {
	if (result.operation === "diagnostics") {
		return formatDiagnostics(result.diagnostics ?? [], root, result.filePath);
	}
	if (result.operation === "hover") {
		return formatHover(result.result);
	}
	if (result.operation === "documentSymbol" || result.operation === "symbols") {
		return formatSymbols(result.result, root);
	}
	if (
		result.operation === "definition" ||
		result.operation === "implementation" ||
		result.operation === "references"
	) {
		return formatLocations(result.result, root);
	}
	if (result.operation === "workspaceSymbols") {
		return formatWorkspaceSymbols(result.result, root);
	}
	return formatUnknown(result.result);
}

/** Format diagnostic messages with their source location. */
export function formatDiagnostics(diagnostics: LspDiagnostic[], root: string, filePath?: string): string {
	if (diagnostics.length === 0) return "No diagnostics reported.";
	const location = filePath ? displayPath(filePath, root) : "";
	const lines = diagnostics.map((diagnostic) => {
		const severity = severityName(diagnostic.severity);
		const position = formatPosition(diagnostic.range.start);
		const source = diagnostic.source ? ` [${diagnostic.source}]` : "";
		const code = diagnostic.code === undefined ? "" : ` (${String(diagnostic.code)})`;
		return `- ${severity} ${location ? `${location}:` : ""}${position}${source}${code}: ${diagnostic.message}`;
	});
	return `Diagnostics (${diagnostics.length}):\n${lines.join("\n")}`;
}

/** Format one or more locations returned by a server. */
export function formatLocations(value: unknown, root: string): string {
	const locations = toLocations(value);
	if (locations.length === 0) return "No locations found.";
	return locations
		.map((location) => {
			const path = displayPath(filePathFromUri(location.uri), root);
			return `- ${path}:${location.range.start.line + 1}:${location.range.start.character + 1}`;
		})
		.join("\n");
}

/** Format the contents of a hover response. */
export function formatHover(value: unknown): string {
	if (!isRecord(value)) return "No hover information found.";
	const contents = value.contents;
	const text = extractText(contents);
	return text || "No hover information found.";
}

/** Format a document symbol tree. */
export function formatSymbols(value: unknown, _root: string): string {
	if (!Array.isArray(value) || value.length === 0) return "No symbols found.";
	const lines: string[] = [];
	const append = (symbol: unknown, depth: number): void => {
		if (!isRecord(symbol)) return;
		const name = readString(symbol, "name");
		if (!name) return;
		const kind = symbolKind(readNumber(symbol, "kind"));
		const detail = readString(symbol, "detail");
		const range = parseRange(symbol.range);
		const location = range ? `:${range.start.line + 1}:${range.start.character + 1}` : "";
		lines.push(`${"  ".repeat(depth)}- ${name}${kind ? ` (${kind})` : ""}${detail ? ` — ${detail}` : ""}${location}`);
		if (Array.isArray(symbol.children)) {
			symbol.children.forEach((child) => {
				append(child, depth + 1);
			});
		}
	};
	value.forEach((symbol) => {
		append(symbol, 0);
	});
	return lines.length > 0 ? lines.join("\n") : "No symbols found.";
}

/** Format workspace symbols returned by a server. */
export function formatWorkspaceSymbols(value: unknown, root: string): string {
	if (!Array.isArray(value) || value.length === 0) return "No workspace symbols found.";
	const lines = value.flatMap((symbol) => {
		if (!isRecord(symbol)) return [];
		const name = readString(symbol, "name");
		if (!name) return [];
		const kind = symbolKind(readNumber(symbol, "kind"));
		const location = isRecord(symbol.location) ? symbol.location : undefined;
		const uri = location ? readString(location, "uri") : undefined;
		const range = location ? parseRange(location.range) : undefined;
		const path = uri ? displayPath(filePathFromUri(uri), root) : "unknown file";
		const position = range ? `:${range.start.line + 1}:${range.start.character + 1}` : "";
		return [`- ${name}${kind ? ` (${kind})` : ""} — ${path}${position}`];
	});
	return lines.length > 0 ? lines.join("\n") : "No workspace symbols found.";
}

/** Format an arbitrary JSON result. */
export function formatUnknown(value: unknown): string {
	if (value === undefined || value === null) return "No result.";
	try {
		const text = JSON.stringify(value, null, 2);
		return text ?? String(value);
	} catch {
		return String(value);
	}
}

/** Extract the text from the several shapes a hover response can use. */
function extractText(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value))
		return value
			.map((entry) => extractText(entry))
			.filter(Boolean)
			.join("\n\n");
	if (isRecord(value)) {
		const text = readString(value, "value");
		if (text !== undefined) return text;
		const language = readString(value, "language");
		const code = readString(value, "code");
		return [language, code].filter(Boolean).join("\n");
	}
	return "";
}

/** Convert a location response into a list of locations. */
function toLocations(value: unknown): Array<{ uri: string; range: LspRange }> {
	const values = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
	return values.flatMap((entry) => {
		if (!isRecord(entry)) return [];
		const uri = readString(entry, "uri") ?? readString(entry, "targetUri");
		const range = parseRange(entry.range) ?? parseRange(entry.targetSelectionRange) ?? parseRange(entry.targetRange);
		return uri && range ? [{ uri, range }] : [];
	});
}

/** Parse a range from an untrusted server result. */
function parseRange(value: unknown): LspRange | undefined {
	if (!isRecord(value)) return undefined;
	const start = parsePosition(value.start);
	const end = parsePosition(value.end);
	return start && end ? { start, end } : undefined;
}

/** Parse a position from an untrusted server result. */
function parsePosition(value: unknown): { line: number; character: number } | undefined {
	if (!isRecord(value)) return undefined;
	const line = readNumber(value, "line");
	const character = readNumber(value, "character");
	return line !== undefined && character !== undefined ? { line, character } : undefined;
}

/** Format a zero-based position as a one-based editor location. */
function formatPosition(position: { line: number; character: number }): string {
	return `${position.line + 1}:${position.character + 1}`;
}

/** The human-readable name of a diagnostic severity. */
function severityName(severity: number | undefined): string {
	switch (severity) {
		case 1:
			return "error";
		case 2:
			return "warning";
		case 3:
			return "information";
		case 4:
			return "hint";
		default:
			return "diagnostic";
	}
}

/** The human-readable name of a symbol kind. */
function symbolKind(kind: number | undefined): string {
	const names: Record<number, string> = {
		1: "file",
		2: "module",
		3: "namespace",
		4: "package",
		5: "class",
		6: "method",
		7: "property",
		8: "field",
		9: "constructor",
		10: "enum",
		11: "interface",
		12: "function",
		13: "variable",
		14: "constant",
		15: "string",
		16: "number",
		17: "boolean",
		18: "array",
		19: "object",
		20: "key",
		21: "null",
		22: "enum member",
		23: "struct",
		24: "event",
		25: "operator",
		26: "type parameter",
	};
	return kind === undefined ? "" : (names[kind] ?? `kind ${kind}`);
}

/** Keep a formatted result within the tool output limit. */
export function limitResult(text: string): string {
	return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[result cut here]` : text;
}
