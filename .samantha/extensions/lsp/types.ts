/**
 * Types used by the language-server client.
 *
 * The extension speaks the small part of the Language Server Protocol that
 * Samantha needs. Keeping the wire types here avoids coupling the extension to
 * a particular language-server package.
 */

/** A zero-based position in a text document. */
export interface LspPosition {
	line: number;
	character: number;
}

/** A zero-based range in a text document. */
export interface LspRange {
	start: LspPosition;
	end: LspPosition;
}

/** A range and the document it belongs to. */
export interface LspLocation {
	uri: string;
	range: LspRange;
}

/** A location as returned by servers that support location links. */
export interface LspLocationLink {
	targetUri: string;
	targetRange: LspRange;
	targetSelectionRange?: LspRange;
}

/** A diagnostic reported by a language server. */
export interface LspDiagnostic {
	range: LspRange;
	severity?: number;
	code?: string | number;
	source?: string;
	message: string;
}

/** A symbol in a document. */
export interface LspDocumentSymbol {
	name: string;
	detail?: string;
	kind?: number;
	range?: LspRange;
	selectionRange?: LspRange;
	children?: LspDocumentSymbol[];
}

/** How a language server synchronizes document text. */
export interface LspTextDocumentSync {
	/** The kind of change notification the server accepts. */
	change: "none" | "full" | "incremental";
	/** Whether the server wants didOpen and didClose notifications. */
	openClose: boolean;
	/** Whether the server wants didSave notifications. */
	save: boolean;
	/** Whether didSave must include the current document text. */
	includeText: boolean;
}

/** The server configuration for one language. */
export interface LspServerConfig {
	/** Executable that starts the language server. It may be omitted for a disabled entry. */
	command?: string;
	/** Arguments passed to the executable. */
	args?: string[];
	/** File extensions handled by this server, including the leading dot. */
	extensions?: string[];
	/** Language identifiers sent in didOpen, keyed by file extension. */
	languageIds?: Record<string, string>;
	/** Extra environment variables for the server. */
	env?: Record<string, string>;
	/** Initialization options passed to the server. */
	initializationOptions?: Record<string, unknown>;
	/** Working directory relative to the project root. */
	cwd?: string;
	/** Whether the server is disabled. */
	disabled?: boolean;
	/** Maximum time to wait for initialization. */
	startupTimeoutMs?: number;
	/** Maximum time to wait for a request. */
	requestTimeoutMs?: number;
}

/** A server configuration that is ready to be started. */
export interface ActiveLspServerConfig extends LspServerConfig {
	/** Executable that starts the language server. */
	command: string;
}

/** The complete language-server configuration. */
export interface LspConfig {
	servers: Record<string, LspServerConfig>;
}

/** The operations exposed by the lsp tool. */
export type LspOperation =
	| "definition"
	| "implementation"
	| "references"
	| "hover"
	| "documentSymbol"
	| "symbols"
	| "workspaceSymbols"
	| "diagnostics";

/** The result of one language-server operation. */
export interface LspOperationResult {
	operation: LspOperation;
	filePath?: string;
	serverName?: string;
	/** The raw result returned by the server, when the operation has one. */
	result?: unknown;
	/** Diagnostics returned by a diagnostics operation. */
	diagnostics?: LspDiagnostic[];
}

/** Whether a value is a plain object received from the protocol. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a string field from an untrusted protocol object. */
export function readString(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === "string" ? value : undefined;
}

/** Read a number field from an untrusted protocol object. */
export function readNumber(record: Record<string, unknown>, key: string): number | undefined {
	const value = record[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Parse a protocol range, returning undefined for malformed data. */
export function parseRange(value: unknown): LspRange | undefined {
	if (!isRecord(value)) return undefined;
	const start = parsePosition(value.start);
	const end = parsePosition(value.end);
	return start && end ? { start, end } : undefined;
}

/** Parse a protocol position, returning undefined for malformed data. */
export function parsePosition(value: unknown): LspPosition | undefined {
	if (!isRecord(value)) return undefined;
	const line = readNumber(value, "line");
	const character = readNumber(value, "character");
	return line !== undefined && character !== undefined ? { line, character } : undefined;
}

/** Parse the text synchronization capabilities declared by a language server. */
export function parseTextDocumentSync(value: unknown): LspTextDocumentSync {
	if (value === undefined) {
		return { change: "none", openClose: false, save: false, includeText: false };
	}
	if (typeof value === "number") {
		return {
			change: value === 2 ? "incremental" : value === 1 ? "full" : "none",
			openClose: value === 1 || value === 2,
			save: false,
			includeText: false,
		};
	}
	if (!isRecord(value)) {
		return { change: "none", openClose: false, save: false, includeText: false };
	}
	const changeValue = value.change;
	const change = changeValue === 2 ? "incremental" : changeValue === 1 ? "full" : "none";
	const saveValue = value.save;
	const save = typeof saveValue === "boolean" ? saveValue : isRecord(saveValue);
	return {
		change,
		openClose: value.openClose === true,
		save,
		includeText: save && isRecord(saveValue) && saveValue.includeText === true,
	};
}

/** Parse one protocol diagnostic, ignoring malformed entries. */
export function parseDiagnostic(value: unknown): LspDiagnostic | undefined {
	if (!isRecord(value)) return undefined;
	const range = parseRange(value.range);
	const message = readString(value, "message");
	if (!range || message === undefined) return undefined;
	const severity = readNumber(value, "severity");
	const codeValue = value.code;
	const code = typeof codeValue === "string" || typeof codeValue === "number" ? codeValue : undefined;
	const source = readString(value, "source");
	return {
		range,
		...(severity === undefined ? {} : { severity }),
		...(code === undefined ? {} : { code }),
		...(source === undefined ? {} : { source }),
		message,
	};
}
