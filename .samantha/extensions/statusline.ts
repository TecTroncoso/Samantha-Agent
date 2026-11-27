/**
 * Status line.
 *
 * The `statusLine` setting names a shell command. Its first line of output is shown in the
 * status bar, which is where a branch name, a build state, or a ticket number belongs. The
 * command runs in the project directory after every turn, so it always shows the current
 * state.
 */

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, getShellConfig } from "@earendil-works/pi-coding-agent";

/** How long the status line command may run before it is given up on. */
const STATUS_LINE_TIMEOUT_MS = 3000;

/** The longest output the status bar shows. */
const MAX_STATUS_CHARS = 120;

/** The key the status line is stored under in the global settings file. */
const SETTING_KEY = "statusLine";

/** Run a shell command in the project directory and return its output. */
async function runShellCommand(command: string, cwd: string): Promise<string | undefined> {
	let shell: ReturnType<typeof getShellConfig>;
	try {
		shell = getShellConfig();
	} catch {
		return undefined;
	}

	// Legacy WSL bash reads the command from stdin; every other shell takes it as an argument.
	const commandFromStdin = shell.commandTransport === "stdin";
	return new Promise((resolve) => {
		const child = spawn(shell.shell, commandFromStdin ? shell.args : [...shell.args, command], {
			cwd,
			stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "ignore"],
			windowsHide: true,
		});
		let stdout = "";
		const timer = setTimeout(() => child.kill(), STATUS_LINE_TIMEOUT_MS);
		if (commandFromStdin) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(command);
		}
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.on("error", () => {
			clearTimeout(timer);
			resolve(undefined);
		});
		child.on("close", () => {
			clearTimeout(timer);
			resolve(stdout);
		});
	});
}

/** The first line of the output, trimmed and cut to what the status bar can show. */
function firstLine(output: string): string {
	const line = output
		.split("\n")
		.map((candidate) => candidate.trim())
		.find((candidate) => candidate.length > 0);
	if (!line) return "";
	return line.length > MAX_STATUS_CHARS ? `${line.slice(0, MAX_STATUS_CHARS - 1)}…` : line;
}

/** Store the status line command in the global settings file. */
function saveStatusLine(command: string): void {
	const path = join(getAgentDir(), "settings.json");
	let settings: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
			settings = parsed as Record<string, unknown>;
		}
	} catch {
		// A missing or unreadable file starts from an empty object.
	}
	settings[SETTING_KEY] = command;
	writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, "utf-8");
}

export default function statusLineExtension(pi: ExtensionAPI): void {
	/** The command the status line runs, or undefined when none is configured. */
	function configuredCommand(): string | undefined {
		const command = pi.getSettings().statusLine?.trim();
		return command ? command : undefined;
	}

	/** Run the status line command and show its output in the status bar. */
	async function refresh(ctx: ExtensionContext): Promise<string | undefined> {
		const command = configuredCommand();
		if (!command) {
			ctx.ui.setStatus("statusline", undefined);
			return undefined;
		}
		const output = await runShellCommand(command, ctx.cwd);
		const text = output === undefined ? undefined : firstLine(output);
		ctx.ui.setStatus("statusline", text || undefined);
		return text;
	}

	pi.on("session_start", async (_event, ctx) => {
		await refresh(ctx);
	});

	pi.on("agent_end", async (_event, ctx) => {
		await refresh(ctx);
	});

	pi.registerCommand("statusline", {
		description: "Show the status line, or set the command it runs",
		handler: async (args, ctx) => {
			const command = args.trim();
			if (!command) {
				const configured = configuredCommand();
				if (!configured) {
					ctx.ui.notify(
						"No status line is configured. Run /statusline <command> to set one, for example " +
							"/statusline git branch --show-current",
						"info",
					);
					return;
				}
				const output = await runShellCommand(configured, ctx.cwd);
				ctx.ui.notify(
					`Status line command: ${configured}\nOutput: ${output === undefined ? "(the command could not run)" : firstLine(output) || "(no output)"}`,
					"info",
				);
				return;
			}

			const output = await runShellCommand(command, ctx.cwd);
			if (output === undefined) {
				ctx.ui.notify(`The command could not run: ${command}`, "error");
				return;
			}
			const text = firstLine(output);
			if (!ctx.hasUI) {
				ctx.ui.notify(`Status line output: ${text || "(no output)"}`, "info");
				return;
			}
			const choice = await ctx.ui.select(`Use this as the status line? "${text || "(no output)"}"`, [
				"Save it",
				"Cancel",
			]);
			if (choice !== "Save it") return;

			saveStatusLine(command);
			try {
				await ctx.reload();
			} catch (error) {
				ctx.ui.notify(
					`The status line was saved, but reloading failed: ${error instanceof Error ? error.message : String(error)}`,
					"warning",
				);
				return;
			}
			ctx.ui.notify(`Status line set to: ${command}`, "info");
		},
	});
}
