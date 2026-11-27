import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { createBashToolDefinition } from "../src/core/tools/bash.ts";
import { createFindToolDefinition } from "../src/core/tools/find.ts";
import { createLsToolDefinition } from "../src/core/tools/ls.ts";
import { ToolOutputSpill } from "../src/core/tools/tool-output.ts";
import {
	cleanupOutputFiles,
	createOutputFileStream,
	OUTPUT_FILE_RETENTION_MS,
	toolOutputDir,
	writeOutputFile,
} from "../src/utils/output-files.ts";

describe("tool output files", () => {
	let agentDir: string;
	let previousAgentDir: string | undefined;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pi-tool-output-"));
		previousAgentDir = process.env[ENV_AGENT_DIR];
		process.env[ENV_AGENT_DIR] = agentDir;
	});

	afterEach(() => {
		if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("keeps output files under the agent directory", () => {
		expect(toolOutputDir()).toBe(join(agentDir, "tool-output"));
	});

	it("writes files to the output directory", async () => {
		const path = await writeOutputFile("pi-test", ".txt", "hello");
		expect(path.startsWith(join(agentDir, "tool-output"))).toBe(true);
		expect(readFileSync(path, "utf-8")).toBe("hello");
	});

	it("streams files to the output directory", async () => {
		const { path, stream } = createOutputFileStream("pi-test", ".log");
		await new Promise<void>((resolve) => {
			stream.write("hello\n", () => stream.end(resolve));
		});
		expect(path.startsWith(join(agentDir, "tool-output"))).toBe(true);
		expect(readFileSync(path, "utf-8")).toBe("hello\n");
	});

	it("removes files older than the retention period and keeps the rest", async () => {
		const old = await writeOutputFile("pi-old", ".txt", "old");
		const fresh = await writeOutputFile("pi-fresh", ".txt", "fresh");
		const longAgo = new Date(Date.now() - OUTPUT_FILE_RETENTION_MS - 60_000);
		utimesSync(old, longAgo, longAgo);

		await cleanupOutputFiles();

		expect(existsSync(old)).toBe(false);
		expect(existsSync(fresh)).toBe(true);
	});

	it("keeps the lines that fit in the reply and spills the rest to a file", async () => {
		const spill = new ToolOutputSpill("pi-spill", 20);
		spill.add("first line");
		spill.add("second line");
		spill.add("third line");

		expect(spill.truncated).toBe(true);
		expect(spill.content).toBe("first line");
		expect(spill.totalLineCount).toBe(3);

		await spill.close();
		const path = spill.fullOutputPath;
		expect(path).toBeDefined();
		expect(path!.startsWith(join(agentDir, "tool-output"))).toBe(true);
		expect(readFileSync(path!, "utf-8")).toBe("first line\nsecond line\nthird line\n");
	});

	it("keeps short output in memory only", async () => {
		const spill = new ToolOutputSpill("pi-spill", 1000);
		spill.add("only line");

		expect(spill.truncated).toBe(false);
		expect(spill.content).toBe("only line");
		await spill.close();
		expect(spill.fullOutputPath).toBeUndefined();
	});

	it("saves the full output of a command under the agent directory", async () => {
		const output = "x".repeat(200_000);
		const tool = createBashToolDefinition(process.cwd(), {
			operations: {
				exec: async (_command, _cwd, { onData }) => {
					onData(Buffer.from(output));
					return { exitCode: 0 };
				},
			},
		});

		const result = await tool.execute("call", { command: "echo" }, undefined, undefined, undefined as never);
		const details = result.details as { fullOutputPath?: string } | undefined;
		expect(details?.fullOutputPath).toBeDefined();
		expect(details!.fullOutputPath!.startsWith(join(agentDir, "tool-output"))).toBe(true);
		expect(readFileSync(details!.fullOutputPath!, "utf-8")).toBe(output);
	});

	it("names the file with the output that did not fit in a directory listing", async () => {
		const names = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, "0")}${"y".repeat(120)}.txt`);
		const root = mkdtempSync(join(tmpdir(), "pi-ls-"));
		const tool = createLsToolDefinition(root, {
			operations: {
				exists: () => true,
				stat: (path) => ({ isDirectory: () => path === root }),
				readdir: () => names,
			},
		});

		const result = await tool.execute("call", { path: root, limit: 1000 }, undefined, undefined, undefined as never);
		const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
		expect(text).toContain("50.0KB limit reached");
		expect(text).toMatch(/Full output: /);

		const details = result.details as { fullOutputPath?: string } | undefined;
		expect(details?.fullOutputPath).toBeDefined();
		expect(details!.fullOutputPath!.startsWith(join(agentDir, "tool-output"))).toBe(true);
		expect(readFileSync(details!.fullOutputPath!, "utf-8").split("\n").filter(Boolean)).toHaveLength(names.length);
		rmSync(root, { recursive: true, force: true });
	});

	it("names the file with the results that did not fit in a search", async () => {
		const names = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, "0")}${"z".repeat(120)}.txt`);
		const tool = createFindToolDefinition(process.cwd(), {
			operations: {
				exists: () => true,
				glob: () => names,
			},
		});

		const result = await tool.execute(
			"call",
			{ pattern: "*.txt", path: process.cwd() },
			undefined,
			undefined,
			undefined as never,
		);
		const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
		expect(text).toContain("50.0KB limit reached");
		expect(text).toMatch(/Full output: /);

		const details = result.details as { fullOutputPath?: string } | undefined;
		expect(details?.fullOutputPath).toBeDefined();
		expect(details!.fullOutputPath!.startsWith(join(agentDir, "tool-output"))).toBe(true);
	});

	it("does not name a file when the output fits", async () => {
		const root = mkdtempSync(join(tmpdir(), "pi-ls-"));
		const tool = createLsToolDefinition(root, {
			operations: {
				exists: () => true,
				stat: (path) => ({ isDirectory: () => path === root }),
				readdir: () => ["one.txt", "two.txt"],
			},
		});

		const result = await tool.execute("call", { path: root }, undefined, undefined, undefined as never);
		const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
		expect(text).not.toContain("Full output");
		expect(result.details).toBeUndefined();
		rmSync(root, { recursive: true, force: true });
	});
});

describe("output files without an agent directory", () => {
	it("falls back to the temp directory when the agent directory cannot be written", async () => {
		const previousAgentDir = process.env[ENV_AGENT_DIR];
		// A path that cannot hold a directory: the file takes its place.
		const blocker = join(mkdtempSync(join(tmpdir(), "pi-blocked-")), "file");
		writeFileSync(blocker, "not a directory");
		process.env[ENV_AGENT_DIR] = blocker;
		try {
			const path = await writeOutputFile("pi-test", ".txt", "hello");
			expect(path.startsWith(tmpdir())).toBe(true);
			expect(readFileSync(path, "utf-8")).toBe("hello");
		} finally {
			if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
			else process.env[ENV_AGENT_DIR] = previousAgentDir;
		}
	});

	it("cleans up the files of the temp fallback", async () => {
		const previousAgentDir = process.env[ENV_AGENT_DIR];
		const blocker = join(mkdtempSync(join(tmpdir(), "pi-blocked-")), "file");
		writeFileSync(blocker, "not a directory");
		process.env[ENV_AGENT_DIR] = blocker;
		try {
			const path = await writeOutputFile("pi-test", ".txt", "hello");
			const longAgo = new Date(Date.now() - OUTPUT_FILE_RETENTION_MS - 60_000);
			utimesSync(path, longAgo, longAgo);

			await cleanupOutputFiles(OUTPUT_FILE_RETENTION_MS, dirname(path));

			expect(existsSync(path)).toBe(false);
		} finally {
			if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
			else process.env[ENV_AGENT_DIR] = previousAgentDir;
		}
	});

	it("falls back to the temp directory when the spill cannot open its file", async () => {
		const previousAgentDir = process.env[ENV_AGENT_DIR];
		const blocker = join(mkdtempSync(join(tmpdir(), "pi-blocked-")), "file");
		writeFileSync(blocker, "not a directory");
		process.env[ENV_AGENT_DIR] = blocker;
		try {
			const spill = new ToolOutputSpill("pi-spill", 10);
			spill.add("first line");
			spill.add("second line");
			await spill.close();

			const path = spill.fullOutputPath;
			expect(path).toBeDefined();
			expect(path!.startsWith(tmpdir())).toBe(true);
			expect(readFileSync(path!, "utf-8")).toBe("first line\nsecond line\n");
		} finally {
			if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
			else process.env[ENV_AGENT_DIR] = previousAgentDir;
		}
	});
});
