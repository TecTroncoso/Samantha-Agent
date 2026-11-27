import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import permissionsExtension from "../../../.samantha/extensions/permissions/index.ts";
import { createAllToolDefinitions, createAllTools, createCodingToolDefinitions } from "../src/core/tools/index.ts";
import { createPatchTool } from "../src/core/tools/patch.ts";
import { parsePatch } from "../src/core/tools/patch-format.ts";
import { createHarness, getToolResult } from "./suite/harness.ts";

function patchText(...lines: string[]): string {
	return ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
}

describe("patch format parser", () => {
	it("parses add, update, move, delete, environment, and end-of-file markers", () => {
		const text = [
			"*** Begin Patch",
			"*** Environment ID: test-env",
			"*** Add File: new.txt",
			"+hello",
			"+world",
			"*** Update File: old.txt",
			"*** Move to: moved.txt",
			"@@ anchor",
			"-old",
			"+new",
			"*** End of File",
			"*** Delete File: deleted.txt",
			"*** End Patch",
		].join("\r\n");
		const result = parsePatch(`\uFEFF${text}`);

		expect(result.status).toBe("success");
		if (result.status !== "success") throw new Error(result.error.message);
		expect(result.environmentId).toBe("test-env");
		expect(result.hunks).toEqual([
			{ type: "add", path: "new.txt", content: "hello\nworld" },
			{
				type: "update",
				path: "old.txt",
				movePath: "moved.txt",
				chunks: [{ oldLines: ["old"], newLines: ["new"], context: "anchor", endOfFile: true }],
			},
			{ type: "delete", path: "deleted.txt" },
		]);
	});

	it("reports the line number and expected syntax for invalid patch lines", () => {
		const result = parsePatch(patchText("*** Update File: file.ts", "this line has no patch prefix", ""));

		expect(result.status).toBe("error");
		if (result.status !== "error") throw new Error("Expected the patch to fail parsing");
		expect(result.error.lineNumber).toBe(3);
		expect(result.error.line).toBe("this line has no patch prefix");
		expect(result.error.message).toContain("line 3");
		expect(result.error.message).toContain("' ' (context), '-' (removed), or '+' (added)");
	});
});

describe("patch tool", () => {
	let testDir: string;

	beforeEach(() => {
		testDir = mkdtempSync(join(tmpdir(), "samantha-patch-tool-"));
	});

	afterEach(() => {
		rmSync(testDir, { recursive: true, force: true });
	});

	it("updates an existing file and returns diff details", async () => {
		const filePath = join(testDir, "file.ts");
		writeFileSync(filePath, "alpha\nbeta\ngamma\n", "utf-8");
		const tool = createPatchTool(testDir);

		const result = await tool.execute("patch-update", {
			patch: patchText("*** Update File: file.ts", "@@", " alpha", "-beta", "+BETA", " gamma"),
		});

		expect(readFileSync(filePath, "utf-8")).toBe("alpha\nBETA\ngamma\n");
		expect(result.content[0]).toEqual({
			type: "text",
			text: "Patched 1 file(s): file.ts (1 chunk)",
		});
		expect(result.details?.diff).toContain("BETA");
		expect(result.details?.patch).toContain("@@");
	});

	it("applies an end-of-file chunk only at the end", async () => {
		const filePath = join(testDir, "end.txt");
		writeFileSync(filePath, "one\ntwo\n", "utf-8");
		const tool = createPatchTool(testDir);

		await tool.execute("patch-end", {
			patch: patchText("*** Update File: end.txt", "@@", "-two", "+TWO", "*** End of File"),
		});

		expect(readFileSync(filePath, "utf-8")).toBe("one\nTWO\n");
	});

	it("separates an appended line from a file without a trailing newline", async () => {
		const filePath = join(testDir, "unterminated.txt");
		writeFileSync(filePath, "existing", "utf-8");
		const tool = createPatchTool(testDir);

		await tool.execute("patch-append", {
			patch: patchText("*** Update File: unterminated.txt", "@@", "+appended"),
		});

		expect(readFileSync(filePath, "utf-8")).toBe("existing\nappended");
	});

	it("keeps multiple insertion chunks in order", async () => {
		const filePath = join(testDir, "insertions.txt");
		writeFileSync(filePath, "", "utf-8");
		const tool = createPatchTool(testDir);

		const result = await tool.execute("patch-insertions", {
			patch: patchText("*** Update File: insertions.txt", "@@", "+first", "@@", "+second"),
		});

		expect(readFileSync(filePath, "utf-8")).toBe("first\nsecond");
		expect(result.details?.diff).toContain("first");
		expect(result.details?.diff).toContain("second");
	});

	it("adds and deletes files", async () => {
		const tool = createPatchTool(testDir);
		const addedPath = join(testDir, "added.txt");
		const deletedPath = join(testDir, "deleted.txt");
		writeFileSync(deletedPath, "delete me", "utf-8");

		await tool.execute("patch-add", {
			patch: patchText("*** Add File: added.txt", "+hello", "+world"),
		});
		expect(readFileSync(addedPath, "utf-8")).toBe("hello\nworld");

		await tool.execute("patch-delete", {
			patch: patchText("*** Delete File: deleted.txt"),
		});
		expect(existsSync(deletedPath)).toBe(false);
	});

	it("moves an updated file to a new path", async () => {
		const sourcePath = join(testDir, "source.txt");
		const destinationPath = join(testDir, "destination.txt");
		writeFileSync(sourcePath, "one\ntwo\n", "utf-8");
		const tool = createPatchTool(testDir);

		await tool.execute("patch-move", {
			patch: patchText("*** Update File: source.txt", "*** Move to: destination.txt", "@@", " one", "-two", "+TWO"),
		});

		expect(existsSync(sourcePath)).toBe(false);
		expect(readFileSync(destinationPath, "utf-8")).toBe("one\nTWO\n");
	});

	it("moves a file without changing its contents", async () => {
		const sourcePath = join(testDir, "source.txt");
		const destinationPath = join(testDir, "destination.txt");
		writeFileSync(sourcePath, "same\n", "utf-8");
		const tool = createPatchTool(testDir);

		await tool.execute("patch-move-unchanged", {
			patch: patchText("*** Update File: source.txt", "*** Move to: destination.txt", "@@", " same"),
		});

		expect(existsSync(sourcePath)).toBe(false);
		expect(readFileSync(destinationPath, "utf-8")).toBe("same\n");
	});

	it("shows numbered nearby lines when an update chunk does not match", async () => {
		const filePath = join(testDir, "file.ts");
		writeFileSync(filePath, "one\ntwo\nthree\n", "utf-8");
		const tool = createPatchTool(testDir);

		await expect(
			tool.execute("patch-miss", {
				patch: patchText("*** Update File: file.ts", "@@", "-missing", "+replacement"),
			}),
		).rejects.toThrow(/Closest lines in file\.ts:[\s\S]*file\.ts:\d+: /);
		expect(readFileSync(filePath, "utf-8")).toBe("one\ntwo\nthree\n");
	});

	it("preserves a BOM and CRLF line endings", async () => {
		const filePath = join(testDir, "windows.txt");
		writeFileSync(filePath, Buffer.from("\uFEFFalpha\r\nbeta\r\n", "utf-8"));
		const tool = createPatchTool(testDir);

		await tool.execute("patch-crlf", {
			patch: patchText("*** Update File: windows.txt", "@@", "-beta", "+gamma"),
		});

		expect(readFileSync(filePath)).toEqual(Buffer.from("\uFEFFalpha\r\ngamma\r\n", "utf-8"));
	});

	it("matches typographic quotes and surrounding whitespace", async () => {
		const filePath = join(testDir, "unicode.ts");
		writeFileSync(filePath, "  const value = “one”;  \n", "utf-8");
		const tool = createPatchTool(testDir);

		await tool.execute("patch-unicode", {
			patch: patchText("*** Update File: unicode.ts", "@@", '-const value = "one";', '+const value = "two";'),
		});

		expect(readFileSync(filePath, "utf-8")).toBe('const value = "two";\n');
	});

	it("accepts input as an alias for patch", () => {
		const tool = createPatchTool(testDir);

		expect(tool.prepareArguments?.({ input: "patch text" })).toEqual({ patch: "patch text" });
	});

	it("registers patch with the built-in and coding tool sets", () => {
		const allDefinitions = createAllToolDefinitions(testDir);
		const codingDefinitions = createCodingToolDefinitions(testDir);

		expect(allDefinitions.patch.name).toBe("patch");
		expect(codingDefinitions.map((definition) => definition.name)).toContain("patch");
	});
});

describe("patch permissions", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "samantha-patch-permissions-"));
	const previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;

	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(join(agentDir, "permissions.json"), { force: true });
	});

	afterAll(() => {
		if (previousAgentDir === undefined) delete process.env.SAMANTHA_CODING_AGENT_DIR;
		else process.env.SAMANTHA_CODING_AGENT_DIR = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("requires approval when any patch path asks", async () => {
		writeFileSync(
			join(agentDir, "permissions.json"),
			JSON.stringify({ rules: [{ tool: "edit", pattern: "**/needs-approval.txt", behavior: "ask" }] }),
			"utf-8",
		);
		const harness = await createHarness({
			extensionFactories: [permissionsExtension],
			tools: [createAllTools(process.cwd()).patch],
			initialActiveToolNames: ["patch"],
		});
		try {
			const safePath = join(harness.tempDir, "safe.txt");
			const approvalPath = join(harness.tempDir, "needs-approval.txt");
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("patch", {
						patch: patchText(`*** Add File: ${safePath}`, "+safe", `*** Add File: ${approvalPath}`, "+ask"),
					}),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("create the files");

			const result = getToolResult(harness, "patch");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("no interactive UI");
			expect(existsSync(safePath)).toBe(false);
			expect(existsSync(approvalPath)).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("checks a move destination against edit permissions", async () => {
		writeFileSync(
			join(agentDir, "permissions.json"),
			JSON.stringify({ rules: [{ tool: "edit", pattern: "**/destination.txt", behavior: "deny" }] }),
			"utf-8",
		);
		const harness = await createHarness({
			extensionFactories: [permissionsExtension],
			tools: [createAllTools(process.cwd()).patch],
			initialActiveToolNames: ["patch"],
		});
		try {
			const sourcePath = join(harness.tempDir, "source.txt");
			const destinationPath = join(harness.tempDir, "destination.txt");
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("patch", {
						patch: patchText(
							`*** Update File: ${sourcePath}`,
							`*** Move to: ${destinationPath}`,
							"@@",
							"-old",
							"+new",
						),
					}),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("move the file");

			const result = getToolResult(harness, "patch");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("Permission denied");
			expect(existsSync(sourcePath)).toBe(false);
			expect(existsSync(destinationPath)).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("applies an edit rule to patch and denies the whole call", async () => {
		writeFileSync(
			join(agentDir, "permissions.json"),
			JSON.stringify({ rules: [{ tool: "edit", pattern: "**/secret.txt", behavior: "deny" }] }),
			"utf-8",
		);
		const harness = await createHarness({
			extensionFactories: [permissionsExtension],
			tools: [createAllTools(process.cwd()).patch],
			initialActiveToolNames: ["patch"],
		});
		try {
			const secretPath = join(harness.tempDir, "secret.txt");
			const safePath = join(harness.tempDir, "safe.txt");
			harness.setResponses([
				fauxAssistantMessage(
					fauxToolCall("patch", {
						patch: patchText(`*** Add File: ${safePath}`, "+safe", `*** Add File: ${secretPath}`, "+secret"),
					}),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("create the files");

			const result = getToolResult(harness, "patch");
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("Permission denied");
			expect(existsSync(secretPath)).toBe(false);
			expect(existsSync(safePath)).toBe(false);
		} finally {
			harness.cleanup();
		}
	});
});
