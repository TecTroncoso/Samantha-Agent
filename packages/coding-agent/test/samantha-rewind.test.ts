import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import rewindExtension from "../../../.samantha/extensions/rewind/index.ts";
import { CheckpointStore, MAX_CHECKPOINTS } from "../../../.samantha/extensions/rewind/store.ts";
import { createAllTools } from "../src/core/tools/index.ts";
import { createHarness, createTestUiContext } from "./suite/harness.ts";

/** A temporary project with a fresh checkpoint store. */
async function createStore(): Promise<{ project: string; file: string; store: CheckpointStore }> {
	const project = mkdtempSync(join(tmpdir(), "samantha-rewind-"));
	const file = join(project, "note.txt");
	const store = await CheckpointStore.open(join(project, "history"), project);
	return { project, file, store };
}

describe("checkpoint store", () => {
	it("restores a file to the state of an earlier checkpoint", async () => {
		const { project, file, store } = await createStore();
		try {
			writeFileSync(file, "one", "utf-8");
			await store.begin("first");
			await store.track(file);

			writeFileSync(file, "two", "utf-8");
			await store.begin("second");
			writeFileSync(file, "three", "utf-8");
			await store.begin("third");

			const [first, second] = store.list();
			expect(await store.plan(first.id)).toEqual([{ path: file, kind: "restore" }]);

			await store.restore(first.id);
			expect(readFileSync(file, "utf-8")).toBe("one");

			await store.restore(second.id);
			expect(readFileSync(file, "utf-8")).toBe("two");
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("deletes a file created after the checkpoint", async () => {
		const { project, file, store } = await createStore();
		try {
			await store.begin("first");
			await store.track(file);
			writeFileSync(file, "created", "utf-8");
			await store.begin("second");

			const [first] = store.list();
			expect(await store.plan(first.id)).toEqual([{ path: file, kind: "delete" }]);
			await store.restore(first.id);
			expect(existsSync(file)).toBe(false);
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("brings back a file deleted after the checkpoint", async () => {
		const { project, file, store } = await createStore();
		try {
			writeFileSync(file, "keep me", "utf-8");
			await store.begin("first");
			await store.track(file);
			rmSync(file);
			await store.begin("second");

			const [first] = store.list();
			await store.restore(first.id);
			expect(readFileSync(file, "utf-8")).toBe("keep me");
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("reports no changes when the files already match", async () => {
		const { project, file, store } = await createStore();
		try {
			writeFileSync(file, "same", "utf-8");
			await store.begin("first");
			await store.track(file);
			await store.begin("second");

			const [, second] = store.list();
			expect(await store.plan(second.id)).toEqual([]);
			expect(await store.restore(second.id)).toEqual({ restored: [], failed: [] });
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("uses the first version for a file first changed after the checkpoint", async () => {
		const { project, file, store } = await createStore();
		try {
			writeFileSync(file, "original", "utf-8");
			await store.begin("first");
			const [first] = store.list();

			await store.begin("second");
			await store.track(file);
			writeFileSync(file, "changed", "utf-8");
			await store.begin("third");

			await store.restore(first.id);
			expect(readFileSync(file, "utf-8")).toBe("original");
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("keeps the history when the store is reopened", async () => {
		const project = mkdtempSync(join(tmpdir(), "samantha-rewind-"));
		const file = join(project, "note.txt");
		const directory = join(project, "history");
		try {
			const store = await CheckpointStore.open(directory, project);
			writeFileSync(file, "before", "utf-8");
			await store.begin("first");
			await store.track(file);
			writeFileSync(file, "after", "utf-8");

			const reopened = await CheckpointStore.open(directory, project);
			expect(reopened.list()).toHaveLength(1);
			await reopened.restore(reopened.list()[0].id);
			expect(readFileSync(file, "utf-8")).toBe("before");
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("drops the oldest checkpoints past the limit", async () => {
		const { project, store } = await createStore();
		try {
			for (let index = 0; index < MAX_CHECKPOINTS + 5; index++) {
				await store.begin(`message ${index}`);
			}
			const checkpoints = store.list();
			expect(checkpoints).toHaveLength(MAX_CHECKPOINTS);
			expect(checkpoints[0].prompt).toBe("message 5");
			expect(checkpoints.at(-1)?.prompt).toBe(`message ${MAX_CHECKPOINTS + 4}`);
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});
});

describe("rewind command", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "samantha-rewind-agent-"));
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

	it("restores the files of the selected checkpoint", async () => {
		const harness = await createHarness({ extensionFactories: [rewindExtension] });
		try {
			const file = join(harness.tempDir, "note.txt");
			const notifications: string[] = [];
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) =>
						title === "Rewind to a checkpoint"
							? options.find((option) => option.includes("second prompt"))
							: "Files only",
					confirm: async () => true,
					notify: (message) => notifications.push(message),
				}),
			});

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: file, content: "one" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
				fauxAssistantMessage(fauxToolCall("write", { path: file, content: "two" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("first prompt");
			await harness.session.prompt("second prompt");
			expect(readFileSync(file, "utf-8")).toBe("two");

			await harness.session.prompt("/rewind");
			await harness.session.waitForIdle();

			expect(readFileSync(file, "utf-8")).toBe("one");
			expect(notifications.join("\n")).toContain("Restored 1 file(s).");
		} finally {
			harness.cleanup();
		}
	});

	it("tracks the files of a patch, including added ones", async () => {
		const harness = await createHarness({
			extensionFactories: [rewindExtension],
			tools: [createAllTools(process.cwd()).patch],
			initialActiveToolNames: ["patch"],
		});
		try {
			const file = join(harness.tempDir, "patched.txt");
			const notifications: string[] = [];
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) => (title === "Rewind to a checkpoint" ? options[0] : "Files only"),
					confirm: async () => true,
					notify: (message) => notifications.push(message),
				}),
			});

			const patch = ["*** Begin Patch", `*** Add File: ${file}`, "+hello", "*** End Patch"].join("\n");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("patch", { patch }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("add the file");
			expect(readFileSync(file, "utf-8")).toBe("hello");

			await harness.session.prompt("/rewind");
			await harness.session.waitForIdle();

			expect(existsSync(file)).toBe(false);
			expect(notifications.join("\n")).toContain("Restored 1 file(s).");
		} finally {
			harness.cleanup();
		}
	});

	it("gives a repeated prompt its own checkpoint after the conversation is rewound", async () => {
		const harness = await createHarness({ extensionFactories: [rewindExtension] });
		try {
			const file = join(harness.tempDir, "note.txt");
			const optionsSeen: string[][] = [];
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) => {
						if (title !== "Rewind to a checkpoint") return "Files only";
						optionsSeen.push(options);
						return options.find((option) => option.includes("same prompt"));
					},
					confirm: async () => true,
					notify: () => {},
				}),
				commandContextActions: {
					waitForIdle: async () => {},
					newSession: async () => ({ cancelled: false }),
					fork: async () => ({ cancelled: false }),
					navigateTree: async (targetId, options) => harness.session.navigateTree(targetId, options),
					switchSession: async () => ({ cancelled: false }),
					reload: async () => {},
				},
			});

			const write = (content: string) =>
				fauxAssistantMessage(fauxToolCall("write", { path: file, content }), { stopReason: "toolUse" });
			harness.setResponses([
				write("one"),
				fauxAssistantMessage("done"),
				write("two"),
				fauxAssistantMessage("done"),
				write("three"),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("first prompt");
			await harness.session.prompt("same prompt");

			const branch = harness.sessionManager.getBranch();
			const assistants = branch.filter((entry) => entry.type === "message" && entry.message.role === "assistant");
			const firstAssistant = assistants[0];
			const lastAssistant = assistants.at(-1);
			if (!firstAssistant || !lastAssistant) throw new Error("expected assistant entries");

			await harness.session.navigateTree(firstAssistant.id, { summarize: false });
			await harness.session.prompt("same prompt");
			expect(readFileSync(file, "utf-8")).toBe("three");

			await harness.session.navigateTree(lastAssistant.id, { summarize: false });
			await harness.session.prompt("/rewind");
			await harness.session.waitForIdle();

			expect(optionsSeen).toHaveLength(1);
			expect(optionsSeen[0]).toHaveLength(2);
			expect(readFileSync(file, "utf-8")).toBe("one");
		} finally {
			harness.cleanup();
		}
	});

	it("navigates the conversation to the selected message", async () => {
		const harness = await createHarness({ extensionFactories: [rewindExtension] });
		let navigatedTo: string | undefined;
		try {
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options) =>
						title === "Rewind to a checkpoint"
							? options.find((option) => option.includes("second prompt"))
							: "Conversation only",
					notify: () => {},
				}),
				commandContextActions: {
					waitForIdle: async () => {},
					newSession: async () => ({ cancelled: false }),
					fork: async () => ({ cancelled: false }),
					navigateTree: async (targetId) => {
						navigatedTo = targetId;
						return { cancelled: false };
					},
					switchSession: async () => ({ cancelled: false }),
					reload: async () => {},
				},
			});

			harness.setResponses([fauxAssistantMessage("first answer"), fauxAssistantMessage("second answer")]);
			await harness.session.prompt("first prompt");
			await harness.session.prompt("second prompt");

			await harness.session.prompt("/rewind");
			await harness.session.waitForIdle();

			const userEntries = harness.sessionManager
				.getBranch()
				.filter((entry) => entry.type === "message" && entry.message.role === "user");
			expect(userEntries).toHaveLength(2);
			expect(navigatedTo).toBe(userEntries[1].id);
		} finally {
			harness.cleanup();
		}
	});

	it("says that there are no checkpoints yet", async () => {
		const harness = await createHarness({ extensionFactories: [rewindExtension] });
		const notifications: string[] = [];
		try {
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async () => undefined,
					notify: (message) => notifications.push(message),
				}),
			});
			await harness.session.prompt("/rewind");
			await harness.session.waitForIdle();

			expect(notifications).toContain("There are no checkpoints in this session yet.");
		} finally {
			harness.cleanup();
		}
	});
});
