import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import statusLineExtension from "../../../.samantha/extensions/statusline.ts";
import { createHarness, createTestUiContext } from "./suite/harness.ts";

/** Whether the machine has a shell the status line can run commands with. */
function hasShell(): boolean {
	try {
		getShellConfig();
		return true;
	} catch {
		return false;
	}
}

let agentDir: string;
let previousAgentDir: string | undefined;

/** The status texts the extension set, by key. */
function statusRecorder(): Map<string, string | undefined> {
	return new Map<string, string | undefined>();
}

describe.skipIf(!hasShell())("status line", () => {
	beforeAll(() => {
		agentDir = mkdtempSync(join(tmpdir(), "samantha-agent-"));
		previousAgentDir = process.env.SAMANTHA_CODING_AGENT_DIR;
	});

	beforeEach(() => {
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

	it("shows the first line of the output in the status bar", async () => {
		const statuses = statusRecorder();
		const harness = await createHarness({
			extensionFactories: [statusLineExtension],
			settings: { statusLine: "echo hello" },
		});
		try {
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					setStatus: (key, text) => statuses.set(key, text),
				}),
			});

			expect(statuses.get("statusline")).toBe("hello");
		} finally {
			harness.cleanup();
		}
	});

	it("says that no status line is configured", async () => {
		const notifications: string[] = [];
		const harness = await createHarness({ extensionFactories: [statusLineExtension] });
		try {
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					notify: (message) => notifications.push(message),
				}),
			});
			await harness.session.prompt("/statusline");
			await harness.session.waitForIdle();

			expect(notifications.join("\n")).toContain("No status line is configured.");
		} finally {
			harness.cleanup();
		}
	});

	it("saves the command in the global settings", async () => {
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(settingsPath, JSON.stringify({ defaultTools: ["read"] }), "utf-8");
		const harness = await createHarness({ extensionFactories: [statusLineExtension] });
		try {
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async () => "Save it",
					notify: () => {},
				}),
			});
			await harness.session.prompt("/statusline echo branch");
			await harness.session.waitForIdle();

			expect(existsSync(settingsPath)).toBe(true);
			const saved = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
			expect(saved.statusLine).toBe("echo branch");
			// The settings that were already there are kept.
			expect(saved.defaultTools).toEqual(["read"]);
		} finally {
			harness.cleanup();
		}
	});
});
