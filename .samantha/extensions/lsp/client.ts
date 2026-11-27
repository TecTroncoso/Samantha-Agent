/**
 * A small Language Server Protocol client over stdio.
 *
 * The extension does not need the complete protocol library. This client
 * implements the JSON-RPC framing used by language servers, handles the
 * requests servers commonly send back to the client, and keeps diagnostics
 * received through publishDiagnostics.
 */

import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import crossSpawn from "cross-spawn";
import { resolveServerCwd } from "./config.ts";
import {
	type ActiveLspServerConfig,
	isRecord,
	type LspDiagnostic,
	type LspTextDocumentSync,
	parseDiagnostic,
	parseTextDocumentSync,
	readNumber,
	readString,
} from "./types.ts";

/** The default timeout for a request. */
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** The default timeout for server initialization. */
const DEFAULT_STARTUP_TIMEOUT_MS = 20_000;

/** The maximum amount of server stderr kept for an error message. */
const MAX_STDERR_CHARS = 16_000;

/** An error returned by the language server for a JSON-RPC request. */
export class LspRequestError extends Error {
	/** The JSON-RPC error code, when the server supplied one. */
	readonly code: number | undefined;

	/** Create an error for a JSON-RPC response. */
	constructor(message: string, code?: number) {
		super(message);
		this.name = "LspRequestError";
		this.code = code;
	}
}

/** A request that is waiting for a response from the server. */
interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer?: NodeJS.Timeout;
	abortCleanup?: () => void;
}

/** Options for one language-server process. */
export interface LspClientOptions {
	config: ActiveLspServerConfig;
	workspaceRoot: string;
	/** Whether commands may be resolved from the project's node_modules directory. */
	allowProjectLocalBinaries?: boolean;
	onDiagnostics?: (uri: string, diagnostics: LspDiagnostic[]) => void;
	onLog?: (message: string) => void;
}

/** A language-server client connected to one child process. */
export class LspClient {
	private readonly options: LspClientOptions;
	private readonly pending = new Map<number, PendingRequest>();
	private child: ChildProcess | undefined;
	private buffer = Buffer.alloc(0);
	private nextId = 1;
	private stderr = "";
	private failure: Error | undefined;
	private initialized = false;
	private startPromise: Promise<void> | undefined;
	private textDocumentSync: LspTextDocumentSync = {
		change: "none",
		openClose: false,
		save: false,
		includeText: false,
	};
	private workspaceSymbolProvider = false;

	/** Create a client for one server configuration. */
	constructor(options: LspClientOptions) {
		this.options = options;
	}

	/** Whether the server process is alive and has completed initialization. */
	get isRunning(): boolean {
		return (
			this.child !== undefined &&
			this.child.exitCode === null &&
			this.child.signalCode === null &&
			this.initialized &&
			this.failure === undefined
		);
	}

	/** The document synchronization behavior declared by the server. */
	get synchronization(): LspTextDocumentSync {
		return this.textDocumentSync;
	}

	/** Whether the server declared support for workspace symbol requests. */
	get supportsWorkspaceSymbols(): boolean {
		return this.workspaceSymbolProvider;
	}

	/** Start the server and complete the LSP initialize handshake. */
	async start(): Promise<void> {
		if (this.initialized && this.child && this.child.exitCode === null) return;
		if (this.startPromise) return this.startPromise;
		const promise = this.startProcess();
		this.startPromise = promise;
		try {
			await promise;
		} finally {
			if (this.startPromise === promise) this.startPromise = undefined;
		}
	}

	/** Start one server process and run the initialize handshake. */
	private async startProcess(): Promise<void> {
		if (this.child && this.child.exitCode === null) await this.stop();
		this.failure = undefined;
		this.initialized = false;
		this.buffer = Buffer.alloc(0);
		this.stderr = "";

		const command = resolveCommand(
			this.options.config.command,
			this.options.workspaceRoot,
			this.options.allowProjectLocalBinaries !== false,
		);
		const args = this.options.config.args ?? [];
		const cwd = resolveServerCwd(this.options.workspaceRoot, this.options.config.cwd);
		const env = { ...process.env, ...(this.options.config.env ?? {}) };
		const child = crossSpawn(command, args, {
			cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.child = child;

		child.on("error", (error) => {
			if (this.child !== child) return;
			this.fail(error instanceof Error ? error : new Error(String(error)));
		});
		child.on("exit", (code, signal) => {
			if (this.child !== child) return;
			const serverError = this.stderr.trim();
			const detail = `Language server exited with code ${code ?? "unknown"}${signal ? ` (${signal})` : ""}${
				serverError ? `: ${serverError}` : ""
			}`;
			this.fail(new Error(detail));
		});
		child.stdout?.on("data", (chunk: Buffer) => this.consumeData(chunk));
		child.stdin?.on("error", (error) => {
			if (this.child !== child) return;
			this.fail(error instanceof Error ? error : new Error(String(error)));
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			this.stderr = `${this.stderr}${chunk.toString("utf8")}`.slice(-MAX_STDERR_CHARS);
		});

		try {
			const rootUri = pathToFileURL(this.options.workspaceRoot).href;
			const result = await this.request(
				"initialize",
				{
					processId: process.pid,
					rootPath: this.options.workspaceRoot,
					rootUri,
					workspaceFolders: [{ uri: rootUri, name: parse(this.options.workspaceRoot).base }],
					initializationOptions: this.options.config.initializationOptions ?? {},
					capabilities: {
						workspace: {
							configuration: true,
							workspaceFolders: true,
						},
						textDocument: {
							synchronization: {
								didSave: true,
							},
							publishDiagnostics: {
								relatedInformation: true,
								tagSupport: { valueSet: [1, 2] },
							},
							hover: { contentFormat: ["markdown", "plaintext"] },
							definition: { linkSupport: true },
							references: {},
							documentSymbol: { hierarchicalDocumentSymbolSupport: true },
							implementation: {},
						},
						general: { positionEncodings: ["utf-16"] },
					},
				},
				this.options.config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
			);
			if (!isRecord(result)) {
				throw new Error("Language server returned an invalid initialize result");
			}
			const capabilities = isRecord(result.capabilities) ? result.capabilities : {};
			this.textDocumentSync = parseTextDocumentSync(capabilities.textDocumentSync);
			const workspaceSymbolProvider = capabilities.workspaceSymbolProvider;
			this.workspaceSymbolProvider = workspaceSymbolProvider === true || isRecord(workspaceSymbolProvider);
			await this.notify("initialized", {});
			this.initialized = true;
		} catch (error) {
			await this.stop();
			throw error instanceof Error ? error : new Error(String(error));
		}
	}

	/** Send a request to the server and wait for its response. */
	async request<T>(method: string, params: unknown, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
		if (this.failure) throw this.failure;
		if (!this.child || this.child.exitCode !== null) {
			throw this.failure ?? new Error("Language server is not running");
		}
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const pending: PendingRequest = {
				resolve: (value) => resolve(value as T),
				reject,
			};
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Language server request "${method}" timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			pending.timer = timer;
			this.pending.set(id, pending);
			try {
				this.write({ jsonrpc: "2.0", id, method, params });
			} catch (error) {
				this.pending.delete(id);
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	/** Send a notification to the server. */
	async notify(method: string, params: unknown): Promise<void> {
		if (this.failure) throw this.failure;
		if (!this.child || this.child.exitCode !== null) {
			throw this.failure ?? new Error("Language server is not running");
		}
		this.write({ jsonrpc: "2.0", method, params });
	}

	/** Stop the server, asking it to shut down cleanly first. */
	async stop(): Promise<void> {
		const child = this.child;
		const wasInitialized = this.initialized;
		this.child = undefined;
		this.initialized = false;
		if (!child) return;

		try {
			if (wasInitialized && child.exitCode === null && child.stdin?.writable) {
				await this.requestWithChild(child, "shutdown", null, 2_000);
				this.writeToChild(child, { jsonrpc: "2.0", method: "exit" });
			}
		} catch {
			// The server may already be gone. The kill below is still required.
		}
		this.rejectPending(new Error("Language server stopped"));
		try {
			child.stdin?.destroy();
		} catch {
			// The pipe may already be closed.
		}
		if (child.exitCode === null) {
			child.kill();
			if (!(await waitForExit(child)) && child.exitCode === null) {
				child.kill("SIGKILL");
				await waitForExit(child);
			}
		}
	}

	/** The stderr collected from the server, for diagnostics in errors. */
	get serverError(): string {
		return this.stderr.trim();
	}

	/** Write a request without using the normal child-process state. */
	private async requestWithChild(
		child: ChildProcess,
		method: string,
		params: unknown,
		timeoutMs: number,
	): Promise<void> {
		const id = this.nextId++;
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Language server shutdown timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			this.pending.set(id, {
				resolve: () => {
					clearTimeout(timer);
					resolve();
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			try {
				this.writeToChild(child, { jsonrpc: "2.0", id, method, params });
			} catch (error) {
				this.pending.delete(id);
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	/** Write a JSON-RPC message to the server process. */
	private write(message: Record<string, unknown>): void {
		if (!this.child) throw new Error("Language server is not running");
		this.writeToChild(this.child, message);
	}

	/** Write a JSON-RPC message to a specific child process. */
	private writeToChild(child: ChildProcess, message: Record<string, unknown>): void {
		const body = JSON.stringify(message);
		const header = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`;
		if (!child.stdin) throw new Error("Language server stdin is not available");
		child.stdin.write(`${header}${body}`);
	}

	/** Consume bytes received from the server. */
	private consumeData(chunk: Buffer): void {
		this.buffer = Buffer.concat([this.buffer, chunk]);
		while (true) {
			const separator = this.buffer.indexOf("\r\n\r\n");
			if (separator === -1) return;
			const header = this.buffer.subarray(0, separator).toString("ascii");
			const match = /content-length:\s*(\d+)/i.exec(header);
			if (!match) {
				this.buffer = this.buffer.subarray(separator + 4);
				continue;
			}
			const length = Number.parseInt(match[1], 10);
			const bodyStart = separator + 4;
			if (!Number.isFinite(length) || length < 0 || this.buffer.length < bodyStart + length) return;
			const body = this.buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
			this.buffer = this.buffer.subarray(bodyStart + length);
			try {
				const value: unknown = JSON.parse(body);
				this.handleMessage(value);
			} catch (error) {
				this.fail(error instanceof Error ? error : new Error(String(error)));
			}
		}
	}

	/** Handle one decoded JSON-RPC message. */
	private handleMessage(value: unknown): void {
		if (!isRecord(value)) return;
		const method = readString(value, "method");
		const id = value.id;
		if (method === undefined) {
			if (typeof id !== "number") return;
			const pending = this.pending.get(id);
			if (!pending) return;
			this.pending.delete(id);
			if (pending.timer) clearTimeout(pending.timer);
			pending.abortCleanup?.();
			const error = value.error;
			if (isRecord(error)) {
				const message = readString(error, "message") ?? "Language server request failed";
				const code = readNumber(error, "code");
				pending.reject(new LspRequestError(message, code));
			} else {
				pending.resolve(value.result);
			}
			return;
		}

		if (id !== undefined && id !== null) {
			this.handleServerRequest(id, method, value.params);
			return;
		}
		this.handleNotification(method, value.params);
	}

	/** Answer a request sent by the language server. */
	private handleServerRequest(id: unknown, method: string, params: unknown): void {
		let response: Record<string, unknown>;
		if (method === "workspace/configuration") {
			const items = isRecord(params) && Array.isArray(params.items) ? params.items : [];
			response = { jsonrpc: "2.0", id, result: items.map(() => null) };
		} else if (method === "workspace/workspaceFolders") {
			response = {
				jsonrpc: "2.0",
				id,
				result: [
					{ uri: pathToFileURL(this.options.workspaceRoot).href, name: parse(this.options.workspaceRoot).base },
				],
			};
		} else if (method === "workspace/applyEdit") {
			response = {
				jsonrpc: "2.0",
				id,
				result: { applied: false, failureReason: "Samantha does not apply edits from a language server" },
			};
		} else if (method === "client/registerCapability" || method === "window/workDoneProgress/create") {
			response = { jsonrpc: "2.0", id, result: null };
		} else {
			response = {
				jsonrpc: "2.0",
				id,
				error: { code: -32601, message: `Method not found: ${method}` },
			};
		}
		try {
			this.write(response);
		} catch (error) {
			this.fail(error instanceof Error ? error : new Error(String(error)));
		}
	}

	/** Handle a notification sent by the language server. */
	private handleNotification(method: string, params: unknown): void {
		if (method === "textDocument/publishDiagnostics") {
			if (!isRecord(params)) return;
			const uri = readString(params, "uri");
			if (!uri || !Array.isArray(params.diagnostics)) return;
			const diagnostics = params.diagnostics
				.map((diagnostic) => parseDiagnostic(diagnostic))
				.filter((diagnostic): diagnostic is LspDiagnostic => diagnostic !== undefined);
			this.options.onDiagnostics?.(uri, diagnostics);
			return;
		}
		if (method === "window/logMessage" && isRecord(params)) {
			this.options.onLog?.(readString(params, "message") ?? "");
		}
	}

	/** Fail all waiting requests and remember the process failure. */
	private fail(error: Error): void {
		if (!this.failure) this.failure = error;
		this.initialized = false;
		if (this.child && this.child.exitCode === null) this.child.kill();
		this.rejectPending(error);
	}

	/** Reject every request waiting for a response. */
	private rejectPending(error: Error): void {
		for (const [id, pending] of this.pending) {
			this.pending.delete(id);
			if (pending.timer) clearTimeout(pending.timer);
			pending.abortCleanup?.();
			pending.reject(error);
		}
	}
}

/** Wait for a child process to leave, so its working directory can be removed. */
async function waitForExit(child: ChildProcess): Promise<boolean> {
	if (child.exitCode !== null || child.signalCode !== null) return true;
	return new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), 2_000);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}

/** Find a trusted executable without resolving commands from an untrusted project. */
export function resolveCommand(command: string, root: string, allowProjectLocalBinaries = true): string {
	const hasPath = command.includes("/") || command.includes("\\") || command.startsWith(".");
	if (hasPath) {
		if (!allowProjectLocalBinaries && !isAbsolute(command)) {
			throw new Error(`Language server command "${command}" is disabled because the project is not trusted`);
		}
		return command;
	}
	if (allowProjectLocalBinaries) {
		let directory = root;
		while (true) {
			const candidate = findExecutable(join(directory, "node_modules", ".bin"), command);
			if (candidate) return candidate;
			const parent = dirname(directory);
			if (parent === directory) break;
			directory = parent;
		}
	}
	return findPathExecutable(command, allowProjectLocalBinaries) ?? command;
}

/** Find a command in PATH, ignoring relative entries for an untrusted project. */
function findPathExecutable(command: string, allowRelativeEntries: boolean): string | undefined {
	for (const entry of (process.env.PATH ?? "").split(delimiter)) {
		if (!entry) continue;
		if (!allowRelativeEntries && !isAbsolute(entry)) continue;
		const candidate = findExecutable(resolve(entry), command);
		if (candidate) return candidate;
	}
	return undefined;
}

/** Find an executable file in one directory. */
function findExecutable(directory: string, command: string): string | undefined {
	const suffixes =
		process.platform === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
	for (const suffix of suffixes) {
		const candidate = join(directory, `${command}${suffix}`);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}
