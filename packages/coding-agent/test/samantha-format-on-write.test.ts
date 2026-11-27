import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	findExecutable,
	findExecutables,
	projectSupportsFormatter,
} from "../../../.samantha/extensions/format-on-write/formatters.ts";
import formatOnWriteExtension from "../../../.samantha/extensions/format-on-write/index.ts";
import { createHarness, getToolResult } from "./suite/harness.ts";

const UPPERCASE_SCRIPT = `import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
writeFileSync(file, readFileSync(file, "utf-8").toUpperCase());
`;

let agentDir: string;
let scriptPath: string;
let previousAgentDir: string | undefined;

describe("Samantha format-on-write", () => {
	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "samantha-formatters-"));
		scriptPath = join(agentDir, "uppercase.mjs");
		writeFileSync(scriptPath, UPPERCASE_SCRIPT);
		previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		if (previousAgentDir === undefined) delete process.env.SAMANTHA_CODING_AGENT_DIR;
		else process.env.SAMANTHA_CODING_AGENT_DIR = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("finds a command on the PATH and rejects one that is not there", async () => {
		const node = await findExecutable("node", agentDir);
		expect(node).toBeDefined();
		expect(await findExecutable("samantha-command-that-does-not-exist", agentDir)).toBeUndefined();
	});

	it.skipIf(process.platform !== "win32")(
		"prefers the Windows command file over the shell script npm writes next to it",
		async () => {
			const project = mkdtempSync(join(tmpdir(), "samantha-win-bin-"));
			try {
				const binDir = join(project, "node_modules", ".bin");
				mkdirSync(binDir, { recursive: true });
				writeFileSync(join(binDir, "samantha-fake"), "#!/bin/sh\nexit 0\n");
				writeFileSync(join(binDir, "samantha-fake.cmd"), "@echo off\r\nexit /b 0\r\n");

				expect(await findExecutable("samantha-fake", project)).toBe(join(binDir, "samantha-fake.cmd"));
				expect(await findExecutables("samantha-fake", project)).toEqual([join(binDir, "samantha-fake.cmd")]);
			} finally {
				rmSync(project, { recursive: true, force: true });
			}
		},
	);

	it.skipIf(process.platform !== "win32")("does not return a shell script that Windows cannot start", async () => {
		const project = mkdtempSync(join(tmpdir(), "samantha-win-script-"));
		try {
			const binDir = join(project, "node_modules", ".bin");
			mkdirSync(binDir, { recursive: true });
			writeFileSync(join(binDir, "samantha-only-script"), "#!/bin/sh\nexit 0\n");

			expect(await findExecutable("samantha-only-script", project)).toBeUndefined();
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("requires the project to declare the package a formatter runs", async () => {
		const project = mkdtempSync(join(tmpdir(), "samantha-project-"));
		try {
			writeFileSync(join(project, "package.json"), JSON.stringify({ devDependencies: { prettier: "3.0.0" } }));
			const definition = {
				name: "prettier",
				extensions: [".ts"],
				command: ["prettier", "--write", "$FILE"],
				requiresDependency: "prettier",
			};
			expect(await projectSupportsFormatter(definition, project)).toBe(true);
			expect(await projectSupportsFormatter(definition, agentDir)).toBe(false);
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("formats a file after the agent writes it", async () => {
		writeFileSync(
			join(agentDir, "formatters.json"),
			JSON.stringify({
				enabled: true,
				formatters: [{ name: "uppercase", extensions: [".txt"], command: ["node", scriptPath, "$FILE"] }],
			}),
		);

		const harness = await createHarness({
			extensionFactories: [formatOnWriteExtension],
			initialActiveToolNames: ["write"],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: "notes.txt", content: "hello" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			expect(text).toContain("Formatted notes.txt with uppercase.");
			expect(readFileSync(join(harness.tempDir, "notes.txt"), "utf-8")).toBe("HELLO");
		} finally {
			harness.cleanup();
		}
	});

	it("leaves the file untouched when the config turns formatting off", async () => {
		writeFileSync(
			join(agentDir, "formatters.json"),
			JSON.stringify({
				enabled: false,
				formatters: [{ name: "uppercase", extensions: [".txt"], command: ["node", scriptPath, "$FILE"] }],
			}),
		);

		const harness = await createHarness({
			extensionFactories: [formatOnWriteExtension],
			initialActiveToolNames: ["write"],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: "notes.txt", content: "hello" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			expect(text).not.toContain("Formatted");
			expect(readFileSync(join(harness.tempDir, "notes.txt"), "utf-8")).toBe("hello");
		} finally {
			harness.cleanup();
		}
	});

	it("reports a formatter that fails instead of breaking the tool result", async () => {
		writeFileSync(
			join(agentDir, "formatters.json"),
			JSON.stringify({
				enabled: true,
				formatters: [{ name: "broken", extensions: [".txt"], command: ["node", "-e", "process.exit(3)"] }],
			}),
		);

		const harness = await createHarness({
			extensionFactories: [formatOnWriteExtension],
			initialActiveToolNames: ["write"],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: "notes.txt", content: "hello" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			expect(text).toContain("Formatting notes.txt with broken failed");
			expect(result.isError).toBe(false);
			expect(readFileSync(join(harness.tempDir, "notes.txt"), "utf-8")).toBe("hello");
		} finally {
			harness.cleanup();
		}
	});

	it("does nothing when the file extension has no formatter", async () => {
		writeFileSync(
			join(agentDir, "formatters.json"),
			JSON.stringify({
				enabled: true,
				formatters: [{ name: "uppercase", extensions: [".txt"], command: ["node", scriptPath, "$FILE"] }],
			}),
		);

		const harness = await createHarness({
			extensionFactories: [formatOnWriteExtension],
			initialActiveToolNames: ["write"],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: "notes.md", content: "hello" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("write the file");

			const result = getToolResult(harness, "write");
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			expect(text).not.toContain("Formatted");
			expect(existsSync(join(harness.tempDir, "notes.md"))).toBe(true);
		} finally {
			harness.cleanup();
		}
	});

	it("formats the files a patch names", async () => {
		writeFileSync(
			join(agentDir, "formatters.json"),
			JSON.stringify({
				enabled: true,
				formatters: [{ name: "uppercase", extensions: [".txt"], command: ["node", scriptPath, "$FILE"] }],
			}),
		);

		const harness = await createHarness({
			extensionFactories: [formatOnWriteExtension],
			initialActiveToolNames: ["patch"],
		});
		try {
			const patch = ["*** Begin Patch", "*** Add File: notes.txt", "+hello", "*** End Patch"].join("\n");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("patch", { patch }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("patch the file");

			const result = getToolResult(harness, "patch");
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			expect(text).toContain("Formatted notes.txt with uppercase.");
			expect(readFileSync(join(harness.tempDir, "notes.txt"), "utf-8")).toBe("HELLO");
		} finally {
			harness.cleanup();
		}
	});

	it("formats the files a patch names when the header is indented", async () => {
		writeFileSync(
			join(agentDir, "formatters.json"),
			JSON.stringify({
				enabled: true,
				formatters: [{ name: "uppercase", extensions: [".txt"], command: ["node", scriptPath, "$FILE"] }],
			}),
		);

		const harness = await createHarness({
			extensionFactories: [formatOnWriteExtension],
			initialActiveToolNames: ["patch"],
		});
		try {
			const patch = ["*** Begin Patch", "\t*** Add File: notes.txt", "+hello", "*** End Patch"].join("\n");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("patch", { patch }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("patch the file");

			const result = getToolResult(harness, "patch");
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			expect(text).toContain("Formatted notes.txt with uppercase.");
			expect(readFileSync(join(harness.tempDir, "notes.txt"), "utf-8")).toBe("HELLO");
		} finally {
			harness.cleanup();
		}
	});
});
