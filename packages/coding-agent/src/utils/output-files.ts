/**
 * Output files: files pi writes so the model can use output it was not shown in full, such as the
 * full text of truncated tool output, binary MCP resources, and images shown by codemode scripts.
 * Every output file is created here, so where they are stored can change in one place.
 *
 * They live under the agent directory, next to the sessions and the settings, so a portable setup
 * keeps them with the rest of its state. Files older than a week are removed, so they do not pile
 * up. The OS temp directory is only a fallback for when the agent directory cannot be written.
 */

import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, openSync, type WriteStream } from "node:fs";
import { readdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";

/** Output can carry private data, so only the user may read the files. */
const OUTPUT_FILE_MODE = 0o600;

/** The directory holding output files is private too. */
const OUTPUT_DIR_MODE = 0o700;

/** How long an output file is kept. */
export const OUTPUT_FILE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The shortest gap between two cleanups. */
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** The last cleanup of each output directory, so a new one is swept as soon as it is used. */
const lastCleanupAt = new Map<string, number>();

/** The directory where output files are kept. */
export function toolOutputDir(): string {
	return join(getAgentDir(), "tool-output");
}

/**
 * The directory used when the agent directory cannot hold the output.
 *
 * It is a directory of its own, so the cleanup only removes the files pi wrote and never the
 * other files the system keeps in the temp directory.
 */
function fallbackOutputDir(): string {
	return join(tmpdir(), "pi-tool-output");
}

/** Remove output files that are older than the retention period. */
export async function cleanupOutputFiles(
	maxAgeMs: number = OUTPUT_FILE_RETENTION_MS,
	directory: string = toolOutputDir(),
): Promise<void> {
	const now = Date.now();

	let entries: string[];
	try {
		entries = await readdir(directory);
	} catch {
		// The directory does not exist yet, so there is nothing to remove.
		return;
	}

	for (const entry of entries) {
		const path = join(directory, entry);
		try {
			const info = await stat(path);
			if (now - info.mtimeMs > maxAgeMs) await unlink(path);
		} catch {
			// The file is gone or in use. Leave it for the next sweep.
		}
	}
}

/** Start the removal of old output files without waiting for it. Runs at most once an hour. */
export function scheduleOutputFileCleanup(directory: string = toolOutputDir()): void {
	const now = Date.now();
	if (now - (lastCleanupAt.get(directory) ?? 0) < CLEANUP_INTERVAL_MS) return;
	lastCleanupAt.set(directory, now);
	void cleanupOutputFiles(OUTPUT_FILE_RETENTION_MS, directory).catch(() => {});
}

/** A new, unused path: `<dir>/<prefix>-<random hex><extension>`. `extension` includes the dot. */
function createOutputFilePath(directory: string, prefix: string, extension: string): string {
	return join(directory, `${prefix}-${randomBytes(8).toString("hex")}${extension}`);
}

/** Write `data` to a new file in the output directory and return its path. */
export async function writeOutputFile(prefix: string, extension: string, data: string | Uint8Array): Promise<string> {
	try {
		return await writeOutputFileIn(toolOutputDir(), prefix, extension, data);
	} catch {
		// A read-only install cannot hold the output; the temp directory always can.
		return writeOutputFileIn(fallbackOutputDir(), prefix, extension, data);
	}
}

/** Write `data` to a new file in `directory` and return its path. The directory is created when missing. */
async function writeOutputFileIn(
	directory: string,
	prefix: string,
	extension: string,
	data: string | Uint8Array,
): Promise<string> {
	mkdirSync(directory, { recursive: true, mode: OUTPUT_DIR_MODE });
	const path = createOutputFilePath(directory, prefix, extension);
	await writeFile(path, data, { mode: OUTPUT_FILE_MODE, flag: "wx" });
	scheduleOutputFileCleanup(directory);
	return path;
}

/** Open a new output file in the output directory for streamed output. */
export function createOutputFileStream(prefix: string, extension: string): { path: string; stream: WriteStream } {
	try {
		return createOutputFileStreamIn(toolOutputDir(), prefix, extension);
	} catch {
		// A read-only install cannot hold the output; the temp directory always can.
		return createOutputFileStreamIn(fallbackOutputDir(), prefix, extension);
	}
}

/** End the stream and wait until everything written to it has reached the disk. */
export async function closeOutputFileStream(stream: WriteStream): Promise<void> {
	await new Promise<void>((resolve) => {
		stream.once("error", () => resolve());
		stream.end(() => resolve());
	});
}

/** Open a new output file in `directory` for streamed output. The directory is created when missing. */
function createOutputFileStreamIn(
	directory: string,
	prefix: string,
	extension: string,
): { path: string; stream: WriteStream } {
	mkdirSync(directory, { recursive: true, mode: OUTPUT_DIR_MODE });
	const path = createOutputFilePath(directory, prefix, extension);
	// The file is created here, not by the stream, so a directory that cannot hold it is reported
	// now and the caller can fall back to the temp directory. `wx` never follows a link someone
	// else placed at the path.
	const fd = openSync(path, "wx", OUTPUT_FILE_MODE);
	scheduleOutputFileCleanup(directory);
	return { path, stream: createWriteStream(path, { fd, autoClose: true }) };
}
