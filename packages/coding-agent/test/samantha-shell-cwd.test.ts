import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../src/core/extensions/index.ts";
import type { BashOperations } from "../src/core/tools/bash.ts";
import { createBashToolDefinition } from "../src/core/tools/bash.ts";

/** A shell that records the working directory it was given. */
function recordingShell(): { operations: BashOperations; directories: string[] } {
	const directories: string[] = [];
	return {
		directories,
		operations: {
			exec: async (_command, cwd) => {
				directories.push(cwd);
				return { exitCode: 0 };
			},
		},
	};
}

/** A context whose working directory differs from the one the tool was created with. */
function contextAt(cwd: string): ExtensionToolContext {
	return { cwd } as unknown as ExtensionToolContext;
}

/** Run the tool without a context, so the working directory is the one it was created with. */
function run(
	tool: ReturnType<typeof createBashToolDefinition>,
	id: string,
	params: { command: string; cwd?: string },
): Promise<unknown> {
	return tool.execute(id, params, undefined, undefined, undefined as unknown as ExtensionToolContext);
}

describe("shell tool cwd", () => {
	it("runs the command in the session working directory by default", async () => {
		const shell = recordingShell();
		const tool = createBashToolDefinition("/session/dir", {
			operations: shell.operations,
			exposeSessionEnvironment: false,
		});

		await run(tool, "call-1", { command: "echo hi" });

		expect(shell.directories).toEqual(["/session/dir"]);
	});

	it("runs the command in the requested directory", async () => {
		const shell = recordingShell();
		const tool = createBashToolDefinition("/session/dir", {
			operations: shell.operations,
			exposeSessionEnvironment: false,
		});

		await run(tool, "call-2", { command: "echo hi", cwd: "packages/coding-agent" });

		expect(shell.directories).toEqual([resolve("/session/dir", "packages/coding-agent")]);
	});

	it("resolves a relative directory against the context working directory", async () => {
		const shell = recordingShell();
		const tool = createBashToolDefinition("/created/dir", {
			operations: shell.operations,
			exposeSessionEnvironment: false,
		});

		await tool.execute("call-3", { command: "echo hi", cwd: "sub" }, undefined, undefined, contextAt("/session/dir"));

		expect(shell.directories).toEqual([resolve("/session/dir", "sub")]);
	});

	it("keeps an absolute directory as it is", async () => {
		const shell = recordingShell();
		const tool = createBashToolDefinition("/session/dir", {
			operations: shell.operations,
			exposeSessionEnvironment: false,
		});

		await run(tool, "call-4", { command: "echo hi", cwd: join("/other", "dir") });

		expect(shell.directories).toEqual([resolve("/other", "dir")]);
	});
});
