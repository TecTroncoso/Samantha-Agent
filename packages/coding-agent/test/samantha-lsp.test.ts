import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveCommand } from "../../../.samantha/extensions/lsp/client.ts";
import { loadLspConfig } from "../../../.samantha/extensions/lsp/config.ts";
import lspExtension from "../../../.samantha/extensions/lsp/index.ts";
import { LspManager } from "../../../.samantha/extensions/lsp/manager.ts";
import { parseTextDocumentSync } from "../../../.samantha/extensions/lsp/types.ts";
import { createHarness, getMessageText, getToolResult } from "./suite/harness.ts";

const fakeServer = join(import.meta.dirname, "fixtures", "fake-lsp-server.mjs");

/** A project with one TypeScript file and a language-server configuration. */
function createProject(env?: Record<string, string>): { directory: string; file: string; config: string } {
	const directory = mkdtempSync(join(tmpdir(), "samantha-lsp-"));
	const file = join(directory, "example.ts");
	const config = join(directory, "lsp.json");
	writeFileSync(file, "const answer = 42;\n", "utf-8");
	writeFileSync(
		config,
		JSON.stringify({
			servers: {
				fake: {
					command: process.execPath,
					args: [fakeServer],
					extensions: [".ts"],
					languageIds: { ".ts": "typescript" },
					...(env ? { env } : {}),
				},
			},
		}),
		"utf-8",
	);
	return { directory, file, config };
}

/** Read the messages recorded by the fake language server. */
function readLoggedMessages(path: string): Array<{ method?: string; params?: unknown }> {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf-8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { method?: string; params?: unknown });
}

/** Wait until the fake server records a notification with the given method. */
async function waitForLoggedMethod(path: string, method: string): Promise<void> {
	await vi.waitFor(() => {
		expect(readLoggedMessages(path).some((message) => message.method === method)).toBe(true);
	});
}

describe("LSP configuration", () => {
	it("routes project servers before global servers and built-in fallbacks", () => {
		const root = mkdtempSync(join(tmpdir(), "samantha-lsp-config-"));
		const agentDir = join(root, "agent");
		const project = join(root, "project");
		mkdirSync(agentDir);
		mkdirSync(join(project, ".samantha"), { recursive: true });
		writeFileSync(
			join(agentDir, "lsp.json"),
			JSON.stringify({
				servers: {
					global: { command: "global-server", extensions: [".ts"] },
				},
			}),
			"utf-8",
		);
		writeFileSync(
			join(project, ".samantha", "lsp.json"),
			JSON.stringify({
				servers: {
					project: { command: "project-server", extensions: [".ts"] },
				},
			}),
			"utf-8",
		);

		try {
			const config = loadLspConfig(project, agentDir);
			expect(Object.keys(config.servers).slice(0, 2)).toEqual(["project", "global"]);
			expect(config.servers.project.command).toBe("project-server");
			expect(config.servers.global.command).toBe("global-server");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("replaces a global server with the project entry of the same name", () => {
		const root = mkdtempSync(join(tmpdir(), "samantha-lsp-config-"));
		const agentDir = join(root, "agent");
		const project = join(root, "project");
		mkdirSync(agentDir);
		mkdirSync(join(project, ".samantha"), { recursive: true });
		writeFileSync(
			join(agentDir, "lsp.json"),
			JSON.stringify({ servers: { shared: { command: "global-server", extensions: [".ts"] } } }),
			"utf-8",
		);
		writeFileSync(
			join(project, ".samantha", "lsp.json"),
			JSON.stringify({ servers: { shared: { command: "project-server", extensions: [".ts"] } } }),
			"utf-8",
		);

		try {
			const config = loadLspConfig(project, agentDir);
			expect(Object.keys(config.servers).filter((name) => name === "shared")).toHaveLength(1);
			expect(config.servers.shared.command).toBe("project-server");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("does not resolve project-local commands for an untrusted project", () => {
		const project = mkdtempSync(join(tmpdir(), "samantha-lsp-untrusted-"));
		const bin = join(project, "node_modules", ".bin");
		mkdirSync(bin, { recursive: true });
		const localCommand = join(bin, process.platform === "win32" ? "fake-lsp.cmd" : "fake-lsp");
		writeFileSync(localCommand, "not executable in this test\n", "utf-8");

		try {
			const trusted = resolveCommand("fake-lsp", project, true);
			const untrusted = resolveCommand("fake-lsp", project, false);
			expect(trusted.toLowerCase()).toContain(project.toLowerCase());
			expect(untrusted.toLowerCase()).not.toContain(project.toLowerCase());
			expect(() => resolveCommand("./fake-lsp", project, false)).toThrow("not trusted");
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("treats a portable agent configuration inside the project as project-owned", () => {
		const project = mkdtempSync(join(tmpdir(), "samantha-lsp-portable-config-"));
		const agentDir = join(project, ".samantha");
		mkdirSync(agentDir);
		writeFileSync(
			join(agentDir, "lsp.json"),
			JSON.stringify({ servers: { portable: { command: "project-server" } } }),
			"utf-8",
		);

		try {
			const trusted = loadLspConfig(project, agentDir);
			expect(trusted.servers.portable.command).toBe("project-server");

			const untrusted = loadLspConfig(project, agentDir, { projectTrusted: false });
			expect(untrusted.servers.portable).toBeUndefined();
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("ignores project configuration when the project is not trusted", () => {
		const root = mkdtempSync(join(tmpdir(), "samantha-lsp-config-"));
		const agentDir = join(root, "agent");
		const project = join(root, "project");
		mkdirSync(agentDir);
		mkdirSync(join(project, ".samantha"), { recursive: true });
		writeFileSync(
			join(agentDir, "lsp.json"),
			JSON.stringify({ servers: { global: { command: "global-server" } } }),
			"utf-8",
		);
		writeFileSync(
			join(project, ".samantha", "lsp.json"),
			JSON.stringify({ servers: { project: { command: "project-server" } } }),
			"utf-8",
		);

		try {
			const config = loadLspConfig(project, agentDir, { projectTrusted: false });
			expect(config.servers.global.command).toBe("global-server");
			expect(config.servers.project).toBeUndefined();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("LSP synchronization capabilities", () => {
	it("does not assume synchronization when the server omits the capability", () => {
		expect(parseTextDocumentSync(undefined)).toEqual({
			change: "none",
			openClose: false,
			save: false,
			includeText: false,
		});
	});

	it("parses numeric synchronization kinds", () => {
		expect(parseTextDocumentSync(0)).toMatchObject({ change: "none", openClose: false });
		expect(parseTextDocumentSync(1)).toMatchObject({ change: "full", openClose: true });
		expect(parseTextDocumentSync(2)).toMatchObject({ change: "incremental", openClose: true });
	});

	it("parses synchronization options and save text", () => {
		expect(
			parseTextDocumentSync({
				openClose: true,
				change: 2,
				save: { includeText: true },
			}),
		).toEqual({
			change: "incremental",
			openClose: true,
			save: true,
			includeText: true,
		});
	});
});

describe("LSP manager", () => {
	let project: ReturnType<typeof createProject>;
	let manager: LspManager;

	beforeAll(async () => {
		project = createProject();
		manager = new LspManager(loadLspConfig(project.directory, project.directory), project.directory);
	});

	afterAll(async () => {
		await manager.shutdown();
		rmSync(project.directory, { recursive: true, force: true });
	});

	it("starts a server and answers a definition request", async () => {
		expect(manager.status().find((status) => status.name === "fake")?.started).toBe(false);
		const result = await manager.request("definition", project.file, { line: 0, character: 6 });
		expect(result.serverName).toBe("fake");
		expect(result.result).toEqual([
			{
				uri: expect.stringContaining("example.ts"),
				range: { start: { line: 2, character: 3 }, end: { line: 2, character: 8 } },
			},
		]);
		expect(manager.status().find((status) => status.name === "fake")?.started).toBe(true);
	});

	it("returns pull diagnostics and published diagnostics", async () => {
		const result = await manager.request("diagnostics", project.file);
		expect(result.diagnostics).toHaveLength(1);
		expect(result.diagnostics?.[0].message).toBe("pull diagnostic");
	});

	it("falls back to published diagnostics when pull diagnostics are unsupported", async () => {
		const diagnosticProject = createProject({ SAMANTHA_FAKE_LSP_NO_PULL_DIAGNOSTICS: "1" });
		const diagnosticManager = new LspManager(
			loadLspConfig(diagnosticProject.directory, diagnosticProject.directory),
			diagnosticProject.directory,
		);
		try {
			const result = await diagnosticManager.request("diagnostics", diagnosticProject.file);
			expect(result.diagnostics?.map((diagnostic) => diagnostic.message)).toContain("example warning");
		} finally {
			await diagnosticManager.shutdown();
			rmSync(diagnosticProject.directory, { recursive: true, force: true });
		}
	});

	it("propagates diagnostic errors other than an unsupported method", async () => {
		const diagnosticProject = createProject({ SAMANTHA_FAKE_LSP_DIAGNOSTICS_ERROR: "-32603" });
		const diagnosticManager = new LspManager(
			loadLspConfig(diagnosticProject.directory, diagnosticProject.directory),
			diagnosticProject.directory,
		);
		try {
			await expect(diagnosticManager.request("diagnostics", diagnosticProject.file)).rejects.toThrow(
				"Diagnostic request failed",
			);
		} finally {
			await diagnosticManager.shutdown();
			rmSync(diagnosticProject.directory, { recursive: true, force: true });
		}
	});

	it("uses the selected server for workspace symbols", async () => {
		const symbolProject = createProject();
		writeFileSync(
			symbolProject.config,
			JSON.stringify({
				servers: {
					first: {
						command: process.execPath,
						args: [fakeServer],
						extensions: [".ts"],
					},
					selected: {
						command: process.execPath,
						args: [fakeServer],
						extensions: [".ts"],
					},
				},
			}),
			"utf-8",
		);
		const symbolManager = new LspManager(
			loadLspConfig(symbolProject.directory, symbolProject.directory),
			symbolProject.directory,
		);
		try {
			const result = await symbolManager.request("workspaceSymbols", undefined, undefined, "answer", "selected");
			expect(result.serverName).toBe("selected");
			await expect(
				symbolManager.request("workspaceSymbols", undefined, undefined, "answer", "missing"),
			).rejects.toThrow('No language server named "missing"');
		} finally {
			await symbolManager.shutdown();
			rmSync(symbolProject.directory, { recursive: true, force: true });
		}
	});

	it("answers references and document-symbol requests", async () => {
		const references = await manager.request("references", project.file, { line: 0, character: 6 });
		expect(references.result).toEqual([
			{
				uri: expect.stringContaining("example.ts"),
				range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } },
			},
		]);
		const symbols = await manager.request("documentSymbol", project.file);
		expect(symbols.result).toEqual([expect.objectContaining({ name: "answer", kind: 13 })]);
	});

	it("synchronizes changed and saved documents with the server", async () => {
		const syncProject = createProject();
		const log = join(syncProject.directory, "messages.jsonl");
		writeFileSync(
			syncProject.config,
			JSON.stringify({
				servers: {
					fake: {
						command: process.execPath,
						args: [fakeServer],
						extensions: [".ts"],
						env: { SAMANTHA_FAKE_LSP_LOG: log },
					},
				},
			}),
			"utf-8",
		);
		const syncManager = new LspManager(
			loadLspConfig(syncProject.directory, syncProject.directory),
			syncProject.directory,
		);
		try {
			await Promise.all([
				syncManager.request("hover", syncProject.file, { line: 0, character: 6 }),
				syncManager.request("definition", syncProject.file, { line: 0, character: 6 }),
			]);
			writeFileSync(syncProject.file, "const answer = 'updated';\n", "utf-8");
			await syncManager.changeFile(syncProject.file);
			await waitForLoggedMethod(log, "textDocument/didChange");
			await syncManager.saveFile(syncProject.file);
			await waitForLoggedMethod(log, "textDocument/didSave");

			const hover = await syncManager.request("hover", syncProject.file, { line: 0, character: 6 });
			expect(JSON.stringify(hover.result)).toContain("const answer = 'updated';");
			writeFileSync(syncProject.file, "const answer = 'external';\n", "utf-8");
			const externalHover = await syncManager.request("hover", syncProject.file, { line: 0, character: 6 });
			expect(JSON.stringify(externalHover.result)).toContain("const answer = 'external';");
			const diagnostics = await syncManager.request("diagnostics", syncProject.file);
			expect(diagnostics.diagnostics?.map((diagnostic) => diagnostic.message)).toContain(
				"saved: const answer = 'updated';\n",
			);

			const messages = readLoggedMessages(log);
			expect(messages.filter((message) => message.method === "textDocument/didOpen")).toHaveLength(1);
			const changes = messages.filter((message) => message.method === "textDocument/didChange");
			expect(changes).toHaveLength(2);
			expect(changes[0]?.params).toMatchObject({
				textDocument: { version: 2 },
				contentChanges: [
					{
						range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } },
						text: "const answer = 'updated';\n",
					},
				],
			});
			expect(changes[1]?.params).toMatchObject({
				textDocument: { version: 3 },
				contentChanges: [{ text: "const answer = 'external';\n" }],
			});
			expect(messages.some((message) => message.method === "textDocument/didSave")).toBe(true);
		} finally {
			await syncManager.shutdown();
			rmSync(syncProject.directory, { recursive: true, force: true });
		}
	});

	it("uses full document changes when the server declares full synchronization", async () => {
		const syncProject = createProject({
			SAMANTHA_FAKE_LSP_CAPABILITIES: JSON.stringify({
				textDocumentSync: { openClose: true, change: 1 },
				workspaceSymbolProvider: true,
			}),
		});
		const log = join(syncProject.directory, "messages.jsonl");
		writeFileSync(
			syncProject.config,
			JSON.stringify({
				servers: {
					fake: {
						command: process.execPath,
						args: [fakeServer],
						extensions: [".ts"],
						env: {
							SAMANTHA_FAKE_LSP_LOG: log,
							SAMANTHA_FAKE_LSP_CAPABILITIES: JSON.stringify({
								textDocumentSync: { openClose: true, change: 1 },
								workspaceSymbolProvider: true,
							}),
						},
					},
				},
			}),
			"utf-8",
		);
		const syncManager = new LspManager(
			loadLspConfig(syncProject.directory, syncProject.directory),
			syncProject.directory,
		);
		try {
			await syncManager.request("hover", syncProject.file, { line: 0, character: 6 });
			writeFileSync(syncProject.file, "const answer = 'full';\n", "utf-8");
			await syncManager.changeFile(syncProject.file);
			await waitForLoggedMethod(log, "textDocument/didChange");
			await syncManager.saveFile(syncProject.file);

			const messages = readLoggedMessages(log);
			const change = messages.find((message) => message.method === "textDocument/didChange");
			expect(change?.params).toMatchObject({
				textDocument: { version: 2 },
				contentChanges: [{ text: "const answer = 'full';\n" }],
			});
			expect(messages.some((message) => message.method === "textDocument/didSave")).toBe(false);
		} finally {
			await syncManager.shutdown();
			rmSync(syncProject.directory, { recursive: true, force: true });
		}
	});

	it("honors save-only synchronization without opening the document", async () => {
		const syncProject = createProject({
			SAMANTHA_FAKE_LSP_CAPABILITIES: JSON.stringify({
				textDocumentSync: { openClose: false, change: 0, save: { includeText: true } },
				workspaceSymbolProvider: true,
			}),
		});
		const log = join(syncProject.directory, "messages.jsonl");
		writeFileSync(
			syncProject.config,
			JSON.stringify({
				servers: {
					fake: {
						command: process.execPath,
						args: [fakeServer],
						extensions: [".ts"],
						env: {
							SAMANTHA_FAKE_LSP_LOG: log,
							SAMANTHA_FAKE_LSP_CAPABILITIES: JSON.stringify({
								textDocumentSync: { openClose: false, change: 0, save: { includeText: true } },
								workspaceSymbolProvider: true,
							}),
						},
					},
				},
			}),
			"utf-8",
		);
		const syncManager = new LspManager(
			loadLspConfig(syncProject.directory, syncProject.directory),
			syncProject.directory,
		);
		try {
			await syncManager.request("hover", syncProject.file, { line: 0, character: 6 });
			writeFileSync(syncProject.file, "const answer = 'saved';\n", "utf-8");
			await syncManager.changeFile(syncProject.file);
			await syncManager.saveFile(syncProject.file);
			await waitForLoggedMethod(log, "textDocument/didSave");

			const messages = readLoggedMessages(log);
			expect(messages.some((message) => message.method === "textDocument/didOpen")).toBe(false);
			expect(messages.some((message) => message.method === "textDocument/didChange")).toBe(false);
			expect(messages.find((message) => message.method === "textDocument/didSave")?.params).toMatchObject({
				textDocument: { text: "const answer = 'saved';\n" },
			});
		} finally {
			await syncManager.shutdown();
			rmSync(syncProject.directory, { recursive: true, force: true });
		}
	});
});

describe("lsp tool", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "samantha-lsp-agent-"));
	let previousAgentDir: string | undefined;

	beforeAll(() => {
		previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		if (previousAgentDir === undefined) {
			delete process.env.SAMANTHA_CODING_AGENT_DIR;
		} else {
			process.env.SAMANTHA_CODING_AGENT_DIR = previousAgentDir;
		}
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("returns hover information through the extension tool", async () => {
		const harness = await createHarness({ extensionFactories: [lspExtension] });
		try {
			writeFileSync(
				join(agentDir, "lsp.json"),
				JSON.stringify({
					servers: {
						fake: {
							command: process.execPath,
							args: [fakeServer],
							extensions: [".ts"],
							languageIds: { ".ts": "typescript" },
						},
					},
				}),
				"utf-8",
			);
			const file = join(harness.tempDir, "example.ts");
			writeFileSync(file, "const answer = 42;\n", "utf-8");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("lsp", { action: "hover", file, line: 1, column: 7 }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("show the hover information");

			const result = getToolResult(harness, "lsp");
			expect(result.isError).toBe(false);
			expect(getMessageText(result)).toContain("const answer: number");
		} finally {
			await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			harness.cleanup();
		}
	});

	it("does not recreate a language server after shutdown begins", async () => {
		const harness = await createHarness({ extensionFactories: [lspExtension] });
		try {
			writeFileSync(
				join(agentDir, "lsp.json"),
				JSON.stringify({
					servers: {
						fake: {
							command: process.execPath,
							args: [fakeServer],
							extensions: [".ts"],
						},
					},
				}),
				"utf-8",
			);
			const file = join(harness.tempDir, "example.ts");
			writeFileSync(file, "const answer = 42;\n", "utf-8");
			await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("lsp", { action: "hover", file, line: 1, column: 7 }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("show the hover information");

			const result = getToolResult(harness, "lsp");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("while the session is shutting down");
		} finally {
			harness.cleanup();
		}
	});

	it("exposes definitions, references, symbols, and diagnostics through the tool", async () => {
		const harness = await createHarness({ extensionFactories: [lspExtension] });
		try {
			writeFileSync(
				join(agentDir, "lsp.json"),
				JSON.stringify({
					servers: {
						fake: {
							command: process.execPath,
							args: [fakeServer],
							extensions: [".ts"],
							languageIds: { ".ts": "typescript" },
						},
					},
				}),
				"utf-8",
			);
			const file = join(harness.tempDir, "example.ts");
			writeFileSync(file, "const answer = 42;\n", "utf-8");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("lsp", { action: "definition", file, line: 1, column: 7 }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("lsp", { action: "references", file, line: 1, column: 7 }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("lsp", { action: "documentSymbol", file }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("lsp", { action: "workspaceSymbols", query: "answer" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("lsp", { action: "diagnostics", file }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("inspect the code");

			const results = harness.session.messages.filter(
				(message): message is ToolResultMessage => message.role === "toolResult" && message.toolName === "lsp",
			);
			expect(results).toHaveLength(5);
			expect(results.every((result) => !result.isError)).toBe(true);
			expect(getMessageText(results[0])).toContain("example.ts:3:4");
			expect(getMessageText(results[1])).toContain("example.ts:2:3");
			expect(getMessageText(results[2])).toContain("answer (variable)");
			expect(getMessageText(results[3])).toContain("answer");
			expect(getMessageText(results[4])).toContain("pull diagnostic");
		} finally {
			await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			harness.cleanup();
		}
	});
});
