/**
 * Language-server manager.
 *
 * The manager owns the server processes, maps files to the server that handles
 * their extension, and keeps the documents and diagnostics synchronized with
 * the files on disk.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LspClient, LspRequestError } from "./client.ts";
import { normalizeExtension } from "./config.ts";
import {
	type ActiveLspServerConfig,
	isRecord,
	type LspConfig,
	type LspDiagnostic,
	type LspOperation,
	type LspOperationResult,
	type LspPosition,
	parseDiagnostic,
} from "./types.ts";

/** The largest file the extension sends to a language server. */
const MAX_FILE_SIZE_BYTES = 10_000_000;

/** One configured server and its process state. */
interface ServerState {
	name: string;
	config: ActiveLspServerConfig;
	client: LspClient;
	started: boolean;
}

/** One file synchronized with a language server. */
interface OpenDocument {
	serverName: string;
	version: number;
	content: string;
}

/** A summary of one configured server. */
export interface LspServerStatus {
	name: string;
	command: string;
	started: boolean;
}

/** Options that control how a language-server manager runs its processes. */
export interface LspManagerOptions {
	/** Whether commands may be resolved from the project's node_modules directory. */
	allowProjectLocalBinaries?: boolean;
}

/** The manager used by the lsp extension. */
export class LspManager {
	private readonly root: string;
	private readonly servers = new Map<string, ServerState>();
	private readonly openDocuments = new Map<string, OpenDocument>();
	private readonly documentOperations = new Map<string, Promise<void>>();
	private readonly diagnostics = new Map<string, LspDiagnostic[]>();

	/** Create a manager for a project and its language-server configuration. */
	constructor(
		config: LspConfig,
		root: string,
		onDiagnostics?: (uri: string, diagnostics: LspDiagnostic[]) => void,
		options: LspManagerOptions = {},
	) {
		this.root = resolve(root);
		for (const [name, serverConfig] of Object.entries(config.servers)) {
			if (serverConfig.disabled || !serverConfig.command) continue;
			const activeConfig: ActiveLspServerConfig = {
				...serverConfig,
				command: serverConfig.command,
			};
			const state: ServerState = {
				name,
				config: activeConfig,
				client: new LspClient({
					config: activeConfig,
					workspaceRoot: this.root,
					allowProjectLocalBinaries: options.allowProjectLocalBinaries !== false,
					onDiagnostics: (uri, fileDiagnostics) => {
						this.diagnostics.set(uri, fileDiagnostics);
						onDiagnostics?.(uri, fileDiagnostics);
					},
				}),
				started: false,
			};
			this.servers.set(name, state);
		}
	}

	/** The configured servers and whether they are running. */
	status(): LspServerStatus[] {
		return [...this.servers.values()].map((server) => ({
			name: server.name,
			command: server.config.command,
			started: server.started && server.client.isRunning,
		}));
	}

	/** The number of files with diagnostics currently known to the manager. */
	diagnosticFileCount(): number {
		return this.diagnostics.size;
	}

	/** The diagnostics known for one file. */
	diagnosticsFor(filePath: string): LspDiagnostic[] {
		return this.diagnostics.get(pathToFileURL(resolve(this.root, filePath)).href) ?? [];
	}

	/** Send a file's current contents to its language server. */
	async openFile(filePath: string): Promise<void> {
		const absolutePath = resolve(this.root, filePath);
		const server = this.serverForFile(absolutePath);
		if (!server) throw new Error(this.noServerMessage(absolutePath));
		const uri = pathToFileURL(absolutePath).href;
		await this.withDocumentOperation(uri, async () => {
			const content = readDocument(absolutePath);
			await this.ensureStarted(server);
			const open = this.openDocuments.get(uri);
			if (open?.serverName === server.name) {
				if (open.content !== content) await this.sendDocumentChange(server, absolutePath, uri, open, content);
				return;
			}
			await this.sendDocumentOpen(server, absolutePath, uri, content);
		});
	}

	/** Send a changed file to its language server. */
	async changeFile(filePath: string): Promise<void> {
		const absolutePath = resolve(this.root, filePath);
		if (!existsSync(absolutePath)) {
			await this.closeFile(absolutePath);
			return;
		}
		const server = this.serverForFile(absolutePath);
		if (!server) return;
		// Do not start a server just because a file changed. The next query
		// opens the current contents, so an unused server stays lazy.
		if (!server.started || !server.client.isRunning) return;
		const uri = pathToFileURL(absolutePath).href;
		await this.withDocumentOperation(uri, async () => {
			if (!server.started || !server.client.isRunning) return;
			const content = readDocument(absolutePath);
			const open = this.openDocuments.get(uri);
			if (!open || open.serverName !== server.name) {
				await this.sendDocumentOpen(server, absolutePath, uri, content);
				return;
			}
			if (open.content !== content) await this.sendDocumentChange(server, absolutePath, uri, open, content);
		});
	}

	/** Tell the language server that a file was saved. */
	async saveFile(filePath: string): Promise<void> {
		const absolutePath = resolve(this.root, filePath);
		const server = this.serverForFile(absolutePath);
		if (!server || !server.started || !server.client.isRunning) return;
		const uri = pathToFileURL(absolutePath).href;
		await this.withDocumentOperation(uri, async () => {
			if (!server.started || !server.client.isRunning) return;
			let open = this.openDocuments.get(uri);
			if (!open || open.serverName !== server.name) {
				const content = readDocument(absolutePath);
				await this.sendDocumentOpen(server, absolutePath, uri, content);
				open = this.openDocuments.get(uri);
			}
			if (!open || !server.client.synchronization.save) return;
			await server.client.notify("textDocument/didSave", {
				textDocument: {
					uri,
					...(server.client.synchronization.includeText ? { text: readDocument(absolutePath) } : {}),
				},
			});
		});
	}

	/** Close a file in its language server. */
	async closeFile(filePath: string): Promise<void> {
		const absolutePath = resolve(this.root, filePath);
		const uri = pathToFileURL(absolutePath).href;
		await this.withDocumentOperation(uri, async () => {
			const open = this.openDocuments.get(uri);
			if (!open) return;
			const server = this.servers.get(open.serverName);
			this.openDocuments.delete(uri);
			this.diagnostics.delete(uri);
			if (server?.started && server.client.isRunning && server.client.synchronization.openClose) {
				await server.client.notify("textDocument/didClose", { textDocument: { uri } });
			}
		});
	}

	/** Perform one operation against the appropriate language server. */
	async request(
		operation: LspOperation,
		filePath: string | undefined,
		position?: LspPosition,
		query?: string,
		serverName?: string,
	): Promise<LspOperationResult> {
		if (operation === "workspaceSymbols") {
			const server = serverName ? this.servers.get(serverName) : this.firstServer();
			if (!server) {
				throw new Error(
					serverName
						? `No language server named "${serverName}" is configured.`
						: "No language server is configured.",
				);
			}
			await this.ensureStarted(server);
			if (!server.client.supportsWorkspaceSymbols) {
				throw new Error(`Language server "${server.name}" does not support workspace symbols.`);
			}
			const result = await server.client.request(
				"workspace/symbol",
				{ query: query ?? "" },
				server.config.requestTimeoutMs,
			);
			return { operation, serverName: server.name, result };
		}

		if (!filePath) throw new Error(`The ${operation} operation needs a file path.`);
		const absolutePath = resolve(this.root, filePath);
		const server = this.serverForFile(absolutePath);
		if (!server) throw new Error(this.noServerMessage(absolutePath));
		await this.openFile(absolutePath);
		const uri = pathToFileURL(absolutePath).href;
		const positionParams = position
			? { position: { line: position.line, character: position.character } }
			: undefined;

		if (operation === "diagnostics") {
			const diagnostics = await this.requestDiagnostics(server, absolutePath);
			return {
				operation,
				filePath: absolutePath,
				serverName: server.name,
				diagnostics,
				result: diagnostics,
			};
		}

		const method = requestMethod(operation);
		const params = method.startsWith("workspace/")
			? { query: query ?? "" }
			: {
					textDocument: { uri },
					...(positionParams ?? {}),
					...(operation === "references" ? { context: { includeDeclaration: true } } : {}),
				};
		const result = await server.client.request(method, params, server.config.requestTimeoutMs);
		return { operation, filePath: absolutePath, serverName: server.name, result };
	}

	/** Stop every language server owned by the manager. */
	async shutdown(): Promise<void> {
		const servers = [...this.servers.values()];
		this.servers.clear();
		this.openDocuments.clear();
		this.diagnostics.clear();
		await Promise.allSettled(servers.map((server) => server.client.stop()));
	}

	/** Open a document and record the state used by later change and save notifications. */
	private async sendDocumentOpen(
		server: ServerState,
		absolutePath: string,
		uri: string,
		content: string,
	): Promise<void> {
		if (server.client.synchronization.openClose) {
			await server.client.notify("textDocument/didOpen", {
				textDocument: {
					uri,
					languageId: this.languageId(server, absolutePath),
					version: 1,
					text: content,
				},
			});
		}
		this.openDocuments.set(uri, {
			serverName: server.name,
			version: server.client.synchronization.openClose ? 1 : 0,
			content,
		});
	}

	/** Send a document change in the format declared by the server. */
	private async sendDocumentChange(
		server: ServerState,
		absolutePath: string,
		uri: string,
		open: OpenDocument,
		content: string,
	): Promise<void> {
		const synchronization = server.client.synchronization;
		if (synchronization.change === "none") {
			if (synchronization.openClose) {
				await server.client.notify("textDocument/didClose", { textDocument: { uri } });
				await server.client.notify("textDocument/didOpen", {
					textDocument: {
						uri,
						languageId: this.languageId(server, absolutePath),
						version: 1,
						text: content,
					},
				});
				this.openDocuments.set(uri, { serverName: server.name, version: 1, content });
			} else {
				this.openDocuments.set(uri, { ...open, content });
			}
			this.diagnostics.delete(uri);
			return;
		}
		const version = open.version + 1;
		const contentChanges =
			synchronization.change === "incremental"
				? [{ range: fullDocumentRange(open.content), text: content }]
				: [{ text: content }];
		await server.client.notify("textDocument/didChange", {
			textDocument: { uri, version },
			contentChanges,
		});
		this.openDocuments.set(uri, { serverName: server.name, version, content });
		this.diagnostics.delete(uri);
	}

	/** Run one document operation after any earlier operation for that document. */
	private async withDocumentOperation<T>(uri: string, operation: () => Promise<T>): Promise<T> {
		const previous = this.documentOperations.get(uri) ?? Promise.resolve();
		const current = previous.then(operation, operation);
		const queued = current.then(
			() => undefined,
			() => undefined,
		);
		this.documentOperations.set(uri, queued);
		try {
			return await current;
		} finally {
			if (this.documentOperations.get(uri) === queued) this.documentOperations.delete(uri);
		}
	}

	/** Start a server if it is not running yet. */
	private async ensureStarted(server: ServerState): Promise<void> {
		if (server.started && server.client.isRunning) return;
		this.openDocuments.forEach((open, uri) => {
			if (open.serverName !== server.name) return;
			this.openDocuments.delete(uri);
			this.diagnostics.delete(uri);
		});
		await server.client.start();
		server.started = true;
	}

	/** Find the server that handles a file. */
	private serverForFile(filePath: string): ServerState | undefined {
		const extension = normalizeExtension(extname(filePath));
		for (const server of this.servers.values()) {
			if (server.config.extensions?.some((candidate) => normalizeExtension(candidate) === extension)) {
				return server;
			}
		}
		return undefined;
	}

	/** Find a server for workspace-wide operations. */
	private firstServer(): ServerState | undefined {
		return this.servers.values().next().value as ServerState | undefined;
	}

	/** The language identifier sent in didOpen. */
	private languageId(server: ServerState, filePath: string): string {
		const extension = normalizeExtension(extname(filePath));
		const configured = server.config.languageIds?.[extension];
		if (configured) return configured;
		return defaultLanguageId(extension);
	}

	/** The error shown when no server handles a file. */
	private noServerMessage(filePath: string): string {
		const extension = extname(filePath) || "(no extension)";
		return `No language server is configured for ${extension}. Configure one in .samantha/lsp.json.`;
	}

	/** Request pull diagnostics when the server supports them. */
	private async requestDiagnostics(server: ServerState, filePath: string): Promise<LspDiagnostic[]> {
		const uri = pathToFileURL(filePath).href;
		try {
			const result = await server.client.request(
				"textDocument/diagnostic",
				{ textDocument: { uri } },
				server.config.requestTimeoutMs,
			);
			if (!isRecord(result) || !Array.isArray(result.items)) {
				throw new Error("Language server returned an invalid diagnostics result");
			}
			const diagnostics = result.items
				.map((item) => parseDiagnostic(item))
				.filter((item): item is LspDiagnostic => item !== undefined);
			this.diagnostics.set(uri, diagnostics);
			return diagnostics;
		} catch (error) {
			if (error instanceof LspRequestError && error.code === -32601) {
				return this.diagnostics.get(uri) ?? [];
			}
			throw error;
		}
	}
}

/** The LSP method for a file operation. */
function requestMethod(operation: Exclude<LspOperation, "diagnostics" | "workspaceSymbols">): string {
	switch (operation) {
		case "definition":
			return "textDocument/definition";
		case "implementation":
			return "textDocument/implementation";
		case "references":
			return "textDocument/references";
		case "hover":
			return "textDocument/hover";
		case "documentSymbol":
		case "symbols":
			return "textDocument/documentSymbol";
	}
}

/** The usual language identifier for a file extension. */
function defaultLanguageId(extension: string): string {
	switch (extension) {
		case ".ts":
			return "typescript";
		case ".tsx":
			return "typescriptreact";
		case ".js":
		case ".mjs":
		case ".cjs":
			return "javascript";
		case ".jsx":
			return "javascriptreact";
		case ".py":
		case ".pyi":
			return "python";
		case ".go":
			return "go";
		case ".rs":
			return "rust";
		case ".json":
			return "json";
		case ".css":
			return "css";
		case ".scss":
			return "scss";
		case ".html":
			return "html";
		case ".md":
			return "markdown";
		case ".sh":
			return "shellscript";
		case ".sql":
			return "sql";
		default:
			return "plaintext";
	}
}

/** The range covering a complete document, using UTF-16 code-unit offsets. */
function fullDocumentRange(content: string): { start: LspPosition; end: LspPosition } {
	const lines = content.split(/\r\n|\r|\n/);
	const lastLine = lines.at(-1) ?? "";
	return {
		start: { line: 0, character: 0 },
		end: { line: lines.length - 1, character: lastLine.length },
	};
}

/** Read a document and enforce the size limit. */
function readDocument(path: string): string {
	const stats = statSync(path);
	if (!stats.isFile()) throw new Error(`Not a file: ${path}`);
	if (stats.size > MAX_FILE_SIZE_BYTES) {
		throw new Error(`File is too large for language-server analysis: ${path}`);
	}
	return readFileSync(path, "utf-8");
}

/** Convert a file URI to a local path. */
export function filePathFromUri(uri: string): string {
	try {
		return fileURLToPath(uri);
	} catch {
		return uri;
	}
}
