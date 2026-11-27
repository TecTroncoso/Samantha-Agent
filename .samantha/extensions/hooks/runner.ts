/**
 * Running one hook command and reading the decision it returns.
 *
 * The command receives the event as JSON on its standard input, and it answers with JSON on its
 * standard output. The same JSON is also written to a file whose path is in `SAMANTHA_HOOK_INPUT`,
 * for the shells that take the command itself from the standard input.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { DEFAULT_TIMEOUT_SECONDS } from "./config.ts";
import type { HookDecision, HookDefinition, HookInput } from "./types.ts";

/** The most output a hook may produce before it is cut. */
const MAX_OUTPUT_CHARS = 64 * 1024;

/** The biggest payload that also travels in an environment variable. */
const MAX_ENV_JSON_CHARS = 16 * 1024;

/** The result of one hook run. */
export interface HookRun {
	/** The exit code of the command, or undefined when it could not start. */
	exitCode: number | undefined;
	/** What the command wrote to its standard output. */
	stdout: string;
	/** What the command wrote to its standard error. */
	stderr: string;
	/** True when the command was stopped because it took too long. */
	timedOut: boolean;
	/** The decision the command returned, when it returned one. */
	decision: HookDecision | undefined;
	/** Why the output could not be used, when it could not. */
	error: string | undefined;
}

/** The raw result of the process, before the output is read as a decision. */
interface ProcessResult {
	exitCode: number | undefined;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	spawnError?: string;
}

/** Run the command of one hook and collect what it wrote. */
function runCommand(
	definition: HookDefinition,
	payload: string,
	cwd: string,
	inputFile: string,
): Promise<ProcessResult> {
	return new Promise((resolve) => {
		let shell: ReturnType<typeof getShellConfig>;
		try {
			shell = getShellConfig();
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			resolve({ exitCode: undefined, stdout: "", stderr: "", timedOut: false, spawnError: `no shell: ${detail}` });
			return;
		}

		// The legacy WSL bash reads the command from its standard input, so the payload cannot go
		// there; the file in SAMANTHA_HOOK_INPUT carries it instead.
		const commandFromStdin = shell.commandTransport === "stdin";
		const timeoutMs = (definition.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
		const child = spawn(shell.shell, commandFromStdin ? shell.args : [...shell.args, definition.command], {
			cwd,
			env: {
				...process.env,
				SAMANTHA_HOOK_INPUT: inputFile,
				SAMANTHA_HOOK_EVENT: definition.event,
				...(payload.length <= MAX_ENV_JSON_CHARS ? { SAMANTHA_HOOK_INPUT_JSON: payload } : {}),
			},
			stdio: [commandFromStdin ? "ignore" : "pipe", "pipe", "pipe"],
			windowsHide: true,
		});

		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeoutMs);

		if (!commandFromStdin) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(payload);
		}
		child.stdout?.on("data", (chunk: Buffer) => {
			if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk.toString("utf8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ exitCode: undefined, stdout, stderr, timedOut, spawnError: error.message });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ exitCode: code ?? undefined, stdout, stderr, timedOut });
		});
	});
}

/** Read the decision of a hook from the JSON it wrote. */
function parseDecision(value: unknown): { decision?: HookDecision; error?: string } {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { error: "the output is not a JSON object" };
	}
	const entry = value as Record<string, unknown>;
	const decision: HookDecision = {};

	if (entry.decision !== undefined) {
		if (entry.decision !== "deny" && entry.decision !== "ask" && entry.decision !== "block") {
			return { error: 'the "decision" field must be "deny", "ask", or "block"' };
		}
		decision.decision = entry.decision;
	}
	if (entry.reason !== undefined) {
		if (typeof entry.reason !== "string") return { error: 'the "reason" field must be a string' };
		decision.reason = entry.reason;
	}
	if (entry.additionalContext !== undefined) {
		if (typeof entry.additionalContext !== "string") {
			return { error: 'the "additionalContext" field must be a string' };
		}
		decision.additionalContext = entry.additionalContext;
	}

	return { decision };
}

/** Run one hook and return what it decided. */
export async function runHook(definition: HookDefinition, input: HookInput, cwd: string): Promise<HookRun> {
	const payload = JSON.stringify(input);
	const directory = mkdtempSync(join(tmpdir(), "samantha-hook-"));
	const inputFile = join(directory, "input.json");
	writeFileSync(inputFile, payload, "utf-8");

	try {
		const result = await runCommand(definition, payload, cwd, inputFile);
		const trimmed = result.stdout.trim();
		let decision: HookDecision | undefined;
		let error = result.spawnError;

		if (result.timedOut) {
			error = `the hook did not finish within ${definition.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS} seconds`;
		} else if (trimmed.length > 0) {
			try {
				const parsed = parseDecision(JSON.parse(trimmed));
				decision = parsed.decision;
				error = parsed.error;
			} catch (parseError) {
				const detail = parseError instanceof Error ? parseError.message : String(parseError);
				error = `the hook did not return valid JSON: ${detail}`;
			}
		}

		// An exit code of 2 blocks the work and explains itself on the standard error, the same
		// way Claude Code reads it.
		if (result.exitCode === 2) {
			decision = { ...(decision ?? {}), decision: "deny" };
			const reason = result.stderr.trim();
			if (reason) decision.reason = reason;
		}

		return {
			exitCode: result.exitCode,
			stdout: result.stdout,
			stderr: result.stderr,
			timedOut: result.timedOut,
			decision,
			error,
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}
