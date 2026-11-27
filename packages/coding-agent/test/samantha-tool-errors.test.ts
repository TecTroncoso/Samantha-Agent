import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEditToolDefinition } from "../src/core/tools/edit.ts";
import { createFindToolDefinition } from "../src/core/tools/find.ts";
import { createLsToolDefinition } from "../src/core/tools/ls.ts";
import { suggestSimilarNames } from "../src/core/tools/path-suggestions.ts";
import { createReadToolDefinition } from "../src/core/tools/read.ts";

describe("suggestions for paths that do not exist", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pi-tool-errors-"));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("ranks the same name in another case first", () => {
		expect(suggestSimilarNames(["Notes.txt", "notes.txt"], "notes.txt")).toEqual(["Notes.txt"]);
	});

	it("ranks the same name with another extension next", () => {
		expect(suggestSimilarNames(["notes.md", "notes.txt"], "notes.txt")).toEqual(["notes.md"]);
	});

	it("ranks a name that contains the other one next", () => {
		expect(suggestSimilarNames(["old-notes.txt", "notes.txt"], "notes.txt")).toEqual(["old-notes.txt"]);
	});

	it("ranks a typo last", () => {
		expect(suggestSimilarNames(["notes.txtx", "notes.txt"], "notes.txt")).toEqual(["notes.txtx"]);
	});

	it("keeps the three best names", () => {
		const names = ["notes.txt", "notes.ts", "notes.tsx", "notesx.txt", "notes.md"];
		expect(suggestSimilarNames(names, "notes.txt")).toHaveLength(3);
	});

	it("suggests nothing when no name is close", () => {
		expect(suggestSimilarNames(["completely-different.md"], "notes.txt")).toEqual([]);
	});

	it("names the closest line when the text to edit is not found", async () => {
		const file = join(root, "sample.ts");
		writeFileSync(file, "function alpha() {\n\treturn 1;\n}\n");
		const tool = createEditToolDefinition(root);

		await expect(
			tool.execute(
				"call",
				{ path: file, edits: [{ oldText: "function alph() {", newText: "function beta() {" }] },
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow(/Closest line 1: function alpha\(\) \{/);
	});

	it("names the line that only differs in indentation", async () => {
		const file = join(root, "sample.ts");
		writeFileSync(file, "\tfunction alpha() {\n\t\treturn 1;\n\t}\n");
		const tool = createEditToolDefinition(root);

		// The first line is the one that was searched for, with the indentation left out.
		await expect(
			tool.execute(
				"call",
				{
					path: file,
					edits: [
						{
							oldText: "function alpha() {\n\t\treturn 2;\n\t}",
							newText: "function beta() {\n\t\treturn 2;\n\t}",
						},
					],
				},
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow(/Line 1 has the same text/);
	});

	it("teaches the last line when the offset is past the end of the file", async () => {
		const file = join(root, "short.txt");
		writeFileSync(file, "Line 1\nLine 2\nLine 3");
		const tool = createReadToolDefinition(root);

		await expect(
			tool.execute("call", { path: file, offset: 100 }, undefined, undefined, undefined as never),
		).rejects.toThrow(/Offset 100 is beyond end of file \(3 lines total\)\. Use offset=3 to read the last line\./);
	});

	it("suggests a similar name when the file does not exist", async () => {
		writeFileSync(join(root, "notes.txt"), "hello");
		const tool = createReadToolDefinition(root);

		await expect(
			tool.execute("call", { path: join(root, "note.txt") }, undefined, undefined, undefined as never),
		).rejects.toThrow(/Did you mean one of these\?\n.*notes\.txt/);
	});

	it("names the nearest folder when the folder does not exist", async () => {
		mkdirSync(join(root, "project"));
		mkdirSync(join(root, "project", "src"));
		const tool = createLsToolDefinition(root);

		await expect(
			tool.execute(
				"call",
				{ path: join(root, "project", "nope", "deep") },
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow(
			new RegExp(
				`The folder ${join(root, "project", "nope").replace(/\\/g, "\\\\")} does not exist\\. ` +
					`The nearest folder that does is ${join(root, "project").replace(/\\/g, "\\\\")}\\.`,
			),
		);
	});

	it("suggests a similar folder when the folder does not exist", async () => {
		mkdirSync(join(root, "project"));
		mkdirSync(join(root, "project", "src"));
		const tool = createLsToolDefinition(root);

		await expect(
			tool.execute("call", { path: join(root, "project", "srd") }, undefined, undefined, undefined as never),
		).rejects.toThrow(/Did you mean one of these\?/);
	});

	it("names the nearest folder when the search path does not exist", async () => {
		mkdirSync(join(root, "project"));
		const tool = createFindToolDefinition(root, {
			operations: {
				exists: (path) => path === join(root, "project"),
				glob: () => [],
			},
		});

		await expect(
			tool.execute(
				"call",
				{ pattern: "*", path: join(root, "project", "nope", "deep") },
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow(/The nearest folder that does is/);
	});
});
