import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attachSubagentIpc, steerChild } from "../../../.samantha/extensions/subagent/ipc.ts";

const messagingUrl = new URL("../../../.samantha/extensions/subagent/messaging.ts", import.meta.url).href;
const sourceResolver = new URL("../src/experimental/source-resolver.ts", import.meta.url).href;

/** A child script that notifies and queries the parent through the real protocol. */
function writeChildScript(directory: string, body: string): string {
	const path = join(directory, "child.mjs");
	writeFileSync(
		path,
		`import { ChildMessenger } from "${messagingUrl}";
const endpoint = {
	connected: process.connected,
	send: (message, callback) => process.send(message, callback ?? (() => {})),
	on: (event, listener) => process.on(event, listener),
};
const messenger = new ChildMessenger(endpoint);
${body}
`,
		"utf-8",
	);
	return path;
}

/** Run a child script and return what the parent saw. */
async function runChild(
	script: string,
): Promise<{ notifications: string[]; queries: string[]; stdout: string; stderr: string }> {
	const proc = spawn(process.execPath, ["--import", sourceResolver, script], {
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	const notifications: string[] = [];
	const queries: string[] = [];
	let stdout = "";
	let stderr = "";
	proc.stdout?.on("data", (chunk) => {
		stdout += chunk.toString();
	});
	proc.stderr?.on("data", (chunk) => {
		stderr += chunk.toString();
	});
	proc.on("error", (error) => {
		stderr += error.message;
	});

	const done = new Promise<void>((resolve) => {
		proc.on("close", () => resolve());
	});
	attachSubagentIpc(proc, {
		onNotification: (message) => notifications.push(message),
		onQuery: (requestId) => {
			queries.push(requestId);
			proc.send({ id: requestId, kind: "reply", message: "src/app.ts" });
		},
		onQueryExpired: () => {},
		onSpawn: () => {},
	});
	await done;
	return { notifications, queries, stdout, stderr };
}

describe("the IPC channel of a background subagent", () => {
	let directory: string;

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), "samantha-ipc-"));
	});

	afterAll(() => {
		rmSync(directory, { recursive: true, force: true });
	});

	it("delivers a notification and answers a query", async () => {
		const script = writeChildScript(
			directory,
			`await messenger.notify("hello parent");
const answer = await messenger.query("which file?");
console.log("ANSWER:" + answer);
process.exit(0);
`,
		);

		const { notifications, queries, stdout, stderr } = await runChild(script);

		expect(stderr).toBe("");
		expect(notifications).toEqual(["hello parent"]);
		expect(queries).toEqual(["q1"]);
		expect(stdout).toContain("ANSWER:src/app.ts");
	}, 30_000);

	it("steers a running child", async () => {
		const script = writeChildScript(
			directory,
			`messenger.onSteer((message) => console.log("STEER:" + message));
await messenger.notify("ready");
await new Promise((resolve) => setTimeout(resolve, 1500));
process.exit(0);
`,
		);

		const proc = spawn(process.execPath, ["--import", sourceResolver, script], {
			stdio: ["ignore", "pipe", "pipe", "ipc"],
		});
		let stdout = "";
		proc.stdout?.on("data", (chunk) => {
			stdout += chunk.toString();
		});
		const notifications: string[] = [];
		const done = new Promise<void>((resolve) => {
			proc.on("close", () => resolve());
		});
		attachSubagentIpc(proc, {
			onNotification: async (message) => {
				notifications.push(message);
				await steerChild(proc, "focus on permissions");
			},
			onQuery: () => {},
			onQueryExpired: () => {},
			onSpawn: () => {},
		});
		await done;

		expect(notifications).toEqual(["ready"]);
		expect(stdout).toContain("STEER:focus on permissions");
	}, 30_000);
});
