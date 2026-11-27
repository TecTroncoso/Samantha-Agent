/**
 * Language-server tool.
 *
 * The tool exposes the code-intelligence operations that are useful to an
 * agent: definitions, implementations, references, hover information, symbols,
 * and diagnostics. Servers start lazily, and files changed by the agent are
 * synchronized after each edit so diagnostics stay current.
 */

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadLspConfig } from "./config.ts";
import { formatDiagnostics, formatOperationResult, limitResult } from "./format.ts";
import { filePathFromUri, LspManager } from "./manager.ts";
import type { LspOperation, LspPosition } from "./types.ts";

/** The path headers of an OpenCode-style patch. */
const PATCH_FILE_HEADER = /^\s*\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/;
const PATCH_MOVE_HEADER = /^\s*\*\*\* Move to:\s*(.+?)\s*$/;

const LspParams = Type.Object({
	action: Type.Union(
		[
			Type.Literal("definition"),
			Type.Literal("implementation"),
			Type.Literal("references"),
			Type.Literal("hover"),
			Type.Literal("documentSymbol"),
			Type.Literal("symbols"),
			Type.Literal("workspaceSymbols"),
			Type.Literal("diagnostics"),
		],
		{ description: "The language-server operation to perform" },
	),
	file: Type.Optional(
		Type.String({
			description: "Absolute path, or a path relative to the session directory. Not needed for workspaceSymbols.",
		}),
	),
	line: Type.Optional(
		Type.Integer({
			description: "One-based line of the symbol, as shown in an editor. Required for position operations.",
			minimum: 1,
		}),
	),
	column: Type.Optional(
		Type.Integer({
			description: "One-based column of the symbol, as shown in an editor. Required for position operations.",
			minimum: 1,
		}),
	),
	query: Type.Optional(Type.String({ description: "Search query for workspaceSymbols." })),
	server: Type.Optional(
		Type.String({
			description: "Configured server name for workspaceSymbols. Defaults to the first configured server.",
		}),
	),
});

/** Details attached to an lsp tool result. */
interface LspDetails {
	action: LspOperation;
	filePath?: string;
	serverName?: string;
	diagnosticCount?: number;
}

/** Resolve a file path against the session directory. */
function resolveFile(cwd: string, file: string): string {
	return resolve(cwd, file);
}

/** The file paths touched by a tool result. */
function changedPaths(toolName: string, input: Record<string, unknown>): string[] {
	if (toolName === "edit" || toolName === "write") {
		return typeof input.path === "string" ? [input.path] : [];
	}
	if (toolName !== "patch") return [];
	const text = typeof input.patch === "string" ? input.patch : typeof input.input === "string" ? input.input : "";
	return text
		.split(/\r?\n/)
		.map((line) => PATCH_FILE_HEADER.exec(line)?.[1] ?? PATCH_MOVE_HEADER.exec(line)?.[1])
		.filter((path): path is string => path !== undefined)
		.map((path) => path.trim());
}

/** A failed tool result. */
function toolError(message: string): {
	content: Array<{ type: "text"; text: string }>;
	details: undefined;
	isError: true;
} {
	return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** The position required by the position-based operations. */
function requiredPosition(line: number | undefined, column: number | undefined): LspPosition | undefined {
	if (line === undefined || column === undefined) return undefined;
	return { line: line - 1, character: column - 1 };
}

export default function lspExtension(pi: ExtensionAPI): void {
	let manager: LspManager | undefined;
	let managerPromise: Promise<LspManager> | undefined;
	let managerGeneration = 0;
	let configurationError: string | undefined;
	let shuttingDown = false;

	/** Create the manager for the current session. */
	function createManager(ctx: ExtensionContext): LspManager {
		const root = ctx.cwd;
		const config = loadLspConfig(root, getAgentDir(), {
			projectTrusted: ctx.isProjectTrusted(),
		});
		return new LspManager(
			config,
			root,
			(uri, diagnostics) => {
				if (shuttingDown) return;
				const filePath = filePathFromUri(uri);
				const text = formatDiagnostics(diagnostics, root, filePath);
				try {
					pi.sendMessage(
						{
							customType: "samantha-lsp-diagnostics",
							content: `Language-server diagnostics for ${filePath}:\n${text}`,
							display: false,
							details: { uri, diagnostics },
						},
						{ triggerTurn: false },
					);
				} catch {
					// The session may have been replaced while a server was reporting.
				}
			},
			{ allowProjectLocalBinaries: ctx.isProjectTrusted() },
		);
	}

	/** Return the manager, creating it on the first LSP operation. */
	async function ensureManager(ctx: ExtensionContext): Promise<LspManager> {
		if (shuttingDown) throw new Error("Language servers are unavailable while the session is shutting down");
		if (manager) return manager;
		if (!managerPromise) {
			const generation = managerGeneration;
			const pending = Promise.resolve()
				.then(() => createManager(ctx))
				.then(async (created) => {
					if (generation !== managerGeneration) {
						await created.shutdown();
						throw new Error("Language-server manager was stopped before it was ready");
					}
					manager = created;
					configurationError = undefined;
					return created;
				});
			managerPromise = pending;
			try {
				return await pending;
			} catch (error: unknown) {
				if (managerPromise === pending) managerPromise = undefined;
				configurationError = error instanceof Error ? error.message : String(error);
				throw error;
			}
		}
		return managerPromise;
	}

	/** Stop the current manager and forget its configuration error. */
	async function shutdownManager(): Promise<void> {
		const current = manager;
		const pending = managerPromise;
		managerGeneration++;
		manager = undefined;
		managerPromise = undefined;
		configurationError = undefined;
		if (pending) {
			try {
				await pending;
			} catch {
				// The failed initialization has no process to stop.
			}
		}
		await current?.shutdown();
	}

	pi.on("session_start", async () => {
		await shutdownManager();
	});

	pi.on("session_shutdown", async () => {
		shuttingDown = true;
		await shutdownManager();
	});

	pi.on("tool_result", async (event, ctx) => {
		const current = manager;
		if (!current || event.isError) return;
		const paths = changedPaths(event.toolName, event.input);
		if (paths.length === 0) return;
		for (const path of paths) {
			const absolutePath = resolveFile(ctx.cwd, path);
			try {
				if (existsSync(absolutePath) && statSync(absolutePath).isFile()) {
					await current.changeFile(absolutePath);
					await current.saveFile(absolutePath);
				} else {
					await current.closeFile(absolutePath);
				}
			} catch {
				// A language server is optional. A failed synchronization must not
				// turn a successful file operation into a failed tool result.
			}
		}
	});

	pi.registerTool({
		name: "lsp",
		label: "lsp",
		description:
			"Query a language server for code intelligence: definitions, implementations, references, hover information, document symbols, workspace symbols, or diagnostics. Positions are one-based, like the line and column shown in an editor.",
		promptSnippet: "Find definitions, references, document symbols, hover information, and diagnostics",
		promptGuidelines: [
			"Use lsp for code intelligence instead of guessing where a symbol is defined or used.",
			"Use the one-based line and column shown by the read or grep tool for position operations.",
			"Use diagnostics after changing code when the language server reports errors that should be fixed before reporting completion.",
		],
		parameters: LspParams,
		annotations: { readOnlyHint: true },
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				const current = await ensureManager(ctx);
				const operation = params.action as LspOperation;
				const needsFile = operation !== "workspaceSymbols";
				if (needsFile && !params.file) {
					return toolError(`The ${operation} operation needs a file path.`);
				}
				const filePath = params.file ? resolveFile(ctx.cwd, params.file) : undefined;
				if (filePath && (!existsSync(filePath) || !statSync(filePath).isFile())) {
					return toolError(`File does not exist: ${params.file}`);
				}

				const positionRequired =
					operation === "definition" ||
					operation === "implementation" ||
					operation === "references" ||
					operation === "hover";
				const position = requiredPosition(params.line, params.column);
				if (positionRequired && !position) {
					return toolError(`The ${operation} operation needs a one-based line and column.`);
				}

				const result = await current.request(operation, filePath, position, params.query, params.server);
				const text = limitResult(formatOperationResult(result, ctx.cwd));
				return {
					content: [{ type: "text", text }],
					details: {
						action: operation,
						...(result.filePath ? { filePath: result.filePath } : {}),
						...(result.serverName ? { serverName: result.serverName } : {}),
						...(result.diagnostics ? { diagnosticCount: result.diagnostics.length } : {}),
					} satisfies LspDetails,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const prefix = configurationError
					? `Language servers are unavailable: ${configurationError}`
					: `LSP ${params.action} failed`;
				return toolError(`${prefix}: ${message}`);
			}
		},
	});

	pi.registerCommand("lsp", {
		description: "Show the configured language servers and their status",
		handler: async (_args, ctx) => {
			try {
				const current = await ensureManager(ctx);
				const statuses = current.status();
				if (statuses.length === 0) {
					ctx.ui.notify("No language servers are configured.", "info");
					return;
				}
				const lines = statuses.map(
					(status) => `${status.name}: ${status.command} (${status.started ? "running" : "idle"})`,
				);
				ctx.ui.notify(`Language servers:\n${lines.join("\n")}`, "info");
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`Language servers are unavailable: ${message}`, "error");
			}
		},
	});
}
