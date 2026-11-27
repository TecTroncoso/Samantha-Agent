#!/usr/bin/env node
/**
 * A tiny language server used by the Samantha LSP tests.
 *
 * It implements just enough of the protocol to exercise framing, requests,
 * document synchronization, and published diagnostics.
 */

import { appendFileSync } from "node:fs";
import process from "node:process";

let buffer = Buffer.alloc(0);
let nextServerRequestId = 9000;
const documentText = new Map();
const savedText = new Map();

/** Record an incoming message when the test asks for a log. */
function record(message) {
	const path = process.env.SAMANTHA_FAKE_LSP_LOG;
	if (!path) return;
	appendFileSync(path, `${JSON.stringify(message)}\n`, "utf8");
}

function send(message) {
	const body = JSON.stringify(message);
	process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}

function readFrames() {
	while (true) {
		const separator = buffer.indexOf("\r\n\r\n");
		if (separator === -1) return;
		const header = buffer.subarray(0, separator).toString("ascii");
		const match = /content-length:\s*(\d+)/i.exec(header);
		if (!match) {
			buffer = buffer.subarray(separator + 4);
			continue;
		}
		const length = Number.parseInt(match[1], 10);
		const start = separator + 4;
		if (buffer.length < start + length) return;
		const body = buffer.subarray(start, start + length).toString("utf8");
		buffer = buffer.subarray(start + length);
		handle(JSON.parse(body));
	}
}

function handle(message) {
	record(message);
	if (message.method === "initialize") {
		const configuredCapabilities = process.env.SAMANTHA_FAKE_LSP_CAPABILITIES;
		const capabilities = configuredCapabilities
			? JSON.parse(configuredCapabilities)
			: {
					textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
					workspaceSymbolProvider: true,
				};
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: { capabilities },
		});
		return;
	}
	if (message.method === "initialized") {
		const id = nextServerRequestId++;
		send({ jsonrpc: "2.0", id, method: "workspace/configuration", params: { items: [{ section: "typescript" }] } });
		return;
	}
	if (message.method === "textDocument/didOpen") {
		const uri = message.params?.textDocument?.uri;
		documentText.set(uri, message.params?.textDocument?.text ?? "");
		send({
			jsonrpc: "2.0",
			method: "textDocument/publishDiagnostics",
			params: {
				uri,
				diagnostics: [
					{
						range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
						severity: 2,
						source: "fake",
						message: "example warning",
					},
				],
			},
		});
		return;
	}
	if (message.method === "textDocument/didChange") {
		const uri = message.params?.textDocument?.uri;
		const change = message.params?.contentChanges?.[0];
		documentText.set(uri, change?.text ?? "");
		return;
	}
	if (message.method === "textDocument/didSave") {
		const uri = message.params?.textDocument?.uri;
		savedText.set(uri, documentText.get(uri) ?? "");
		return;
	}
	if (message.method === "textDocument/definition" || message.method === "textDocument/implementation") {
		const uri = message.params?.textDocument?.uri;
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: [{ uri, range: { start: { line: 2, character: 3 }, end: { line: 2, character: 8 } } }],
		});
		return;
	}
	if (message.method === "textDocument/references") {
		const uri = message.params?.textDocument?.uri;
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: [{ uri, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } } }],
		});
		return;
	}
	if (message.method === "textDocument/hover") {
		const uri = message.params?.textDocument?.uri;
		const text = documentText.get(uri) ?? "";
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: {
				contents: {
					kind: "markdown",
					value: `\`\`\`ts\nconst answer: number\n${text}\`\`\``,
				},
			},
		});
		return;
	}
	if (message.method === "textDocument/documentSymbol") {
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: [
				{
					name: "answer",
					kind: 13,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } },
					selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
				},
			],
		});
		return;
	}
	if (message.method === "workspace/symbol") {
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: [
				{
					name: "answer",
					kind: 13,
					location: {
						uri: "file:///tmp/example.ts",
						range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
					},
				},
			],
		});
		return;
	}
	if (message.method === "textDocument/diagnostic") {
		const diagnosticError = process.env.SAMANTHA_FAKE_LSP_DIAGNOSTICS_ERROR;
		if (diagnosticError) {
			send({
				jsonrpc: "2.0",
				id: message.id,
				error: { code: Number.parseInt(diagnosticError, 10), message: "Diagnostic request failed" },
			});
			return;
		}
		if (process.env.SAMANTHA_FAKE_LSP_NO_PULL_DIAGNOSTICS === "1") {
			send({
				jsonrpc: "2.0",
				id: message.id,
				error: { code: -32601, message: "Method not found" },
			});
			return;
		}
		const uri = message.params?.textDocument?.uri;
		const items = [
			{
				range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
				severity: 1,
				message: "pull diagnostic",
			},
		];
		if (savedText.has(uri)) {
			items.push({
				range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
				severity: 2,
				message: `saved: ${savedText.get(uri)}`,
			});
		}
		send({
			jsonrpc: "2.0",
			id: message.id,
			result: { kind: "full", items },
		});
		return;
	}
	if (message.method === "shutdown") {
		send({ jsonrpc: "2.0", id: message.id, result: null });
		return;
	}
	if (message.method === "exit") {
		process.exit(0);
	}
}

process.stdin.on("data", (chunk) => {
	buffer = Buffer.concat([buffer, chunk]);
	readFrames();
});
