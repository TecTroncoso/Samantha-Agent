/**
 * File checkpoints for rewind.
 *
 * A checkpoint records the content of every file the session has touched at one moment, so
 * `/rewind` can put the project back the way it was when an earlier user message arrived.
 * The backups are full copies kept in the agent directory, never in the project, and a file
 * the session has not touched is not copied.
 *
 * Each path has a version history: version 1 is the state before the session first changed
 * the file, and every later version is the state at the start of a turn in which the file
 * changed again. A checkpoint points at one version per tracked file; a file that the
 * checkpoint predates falls back to its first version.
 */

import { createHash, randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** How many checkpoints a session keeps. Older ones are dropped with their backups. */
export const MAX_CHECKPOINTS = 100;

/** One backed-up state of one file. */
export interface FileVersion {
	/** Absolute path of the file. */
	path: string;
	/** Version of the backup for this path, starting at 1. */
	version: number;
	/** Whether the file existed when the backup was taken. */
	exists: boolean;
	/** Size and modification time of the file when the backup was taken, 0 when it did not exist. */
	size: number;
	mtimeMs: number;
	/** Permission bits of the file when the backup was taken. */
	mode: number;
}

/** The state of the tracked files at the moment a user message arrived. */
export interface Checkpoint {
	id: string;
	/** First line of the message, for the selector. */
	prompt: string;
	/** Hash of the full message, used to pair the checkpoint with its session entry. */
	promptHash: string;
	/** ISO timestamp of the message. */
	createdAt: string;
	/** Version of every tracked file, keyed by normalized path. */
	files: Record<string, FileVersion>;
}

/** One file change a rewind would make. */
export interface RestoreAction {
	path: string;
	kind: "restore" | "delete";
}

/** What a restore changed, and what it could not change. */
export interface RestoreResult {
	restored: string[];
	failed: Array<{ path: string; message: string }>;
}

interface StoreIndex {
	version: 1;
	cwd: string;
	/** Latest known version of every file the session has touched. */
	tracked: Record<string, FileVersion>;
	/** Version 1 of every tracked file, the fallback for checkpoints that predate it. */
	first: Record<string, FileVersion>;
	checkpoints: Checkpoint[];
}

/** The key a path is stored under. Windows paths are case-insensitive. */
function pathKey(path: string): string {
	return process.platform === "win32" ? path.toLowerCase() : path;
}

/** Hash of a user message, used to pair a checkpoint with its session entry. */
export function hashPrompt(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** Whether an error means the path does not exist. */
function isMissing(error: unknown): boolean {
	return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** Size, modification time, and permission bits, or undefined when the path has no file. */
async function fileInfo(path: string): Promise<{ size: number; mtimeMs: number; mode: number } | undefined> {
	try {
		const stats = await stat(path);
		if (!stats.isFile()) return undefined;
		return { size: stats.size, mtimeMs: stats.mtimeMs, mode: stats.mode };
	} catch (error) {
		if (isMissing(error)) return undefined;
		throw error;
	}
}

/** Compare two files chunk by chunk, without loading either one whole. */
async function sameContent(leftPath: string, rightPath: string): Promise<boolean> {
	const [left, right] = await Promise.all([open(leftPath, "r"), open(rightPath, "r")]);
	const leftBuffer = Buffer.alloc(64 * 1024);
	const rightBuffer = Buffer.alloc(64 * 1024);
	try {
		for (;;) {
			const [leftRead, rightRead] = await Promise.all([
				left.read(leftBuffer, 0, leftBuffer.length, null),
				right.read(rightBuffer, 0, rightBuffer.length, null),
			]);
			if (leftRead.bytesRead !== rightRead.bytesRead) return false;
			if (leftRead.bytesRead === 0) return true;
			if (!leftBuffer.subarray(0, leftRead.bytesRead).equals(rightBuffer.subarray(0, rightRead.bytesRead))) {
				return false;
			}
		}
	} finally {
		await Promise.all([left.close(), right.close()]);
	}
}

/** The first non-empty line, for the selector. */
function preview(text: string): string {
	const line = text.split(/\r?\n/).find((candidate) => candidate.trim().length > 0) ?? "";
	const trimmed = line.trim();
	return trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed;
}

/** The checkpoint history of one session. */
export class CheckpointStore {
	readonly cwd: string;
	readonly directory: string;
	private readonly backups: string;
	private readonly index: StoreIndex;
	private tail: Promise<void>;

	private constructor(directory: string, cwd: string, index: StoreIndex) {
		this.directory = directory;
		this.cwd = cwd;
		this.backups = join(directory, "backups");
		this.index = index;
		this.tail = Promise.resolve();
	}

	/** Open the history of a session, starting a new one when there is no readable index. */
	static async open(directory: string, cwd: string): Promise<CheckpointStore> {
		await mkdir(join(directory, "backups"), { recursive: true });
		let index: StoreIndex = { version: 1, cwd, tracked: {}, first: {}, checkpoints: [] };
		try {
			const parsed = JSON.parse(await readFile(join(directory, "index.json"), "utf-8")) as Partial<StoreIndex>;
			if (parsed.version === 1 && typeof parsed.cwd === "string" && Array.isArray(parsed.checkpoints)) {
				index = {
					version: 1,
					cwd: parsed.cwd,
					tracked: parsed.tracked ?? {},
					first: parsed.first ?? {},
					checkpoints: parsed.checkpoints,
				};
			}
		} catch {
			// A missing or unreadable index starts a new history.
		}
		return new CheckpointStore(directory, cwd, index);
	}

	/** The checkpoints that correspond to a user message, oldest first. */
	list(): Checkpoint[] {
		return this.index.checkpoints.filter((checkpoint) => checkpoint.promptHash !== "");
	}

	/**
	 * Start the checkpoint for a user message that just arrived. Every tracked file is
	 * re-checked first, so a file changed outside the file tools is captured as well.
	 */
	begin(promptText: string): Promise<void> {
		return this.enqueue(async () => {
			const files: Record<string, FileVersion> = {};
			for (const [key, version] of Object.entries(this.index.tracked)) {
				const current = await this.captureIfChanged(version);
				this.index.tracked[key] = current;
				files[key] = current;
			}
			this.index.checkpoints.push({
				id: randomUUID(),
				prompt: preview(promptText),
				promptHash: hashPrompt(promptText),
				createdAt: new Date().toISOString(),
				files,
			});
			if (this.index.checkpoints.length > MAX_CHECKPOINTS) {
				this.index.checkpoints.splice(0, this.index.checkpoints.length - MAX_CHECKPOINTS);
				await this.prune();
			}
			await this.save();
		});
	}

	/**
	 * Back up a file before a tool changes it. Only the first change since the last
	 * checkpoint matters, so a file already tracked for this checkpoint is left alone.
	 */
	track(path: string): Promise<void> {
		return this.enqueue(async () => {
			const key = pathKey(path);
			if (this.index.tracked[key]) return;
			// A custom message can start a run without a user checkpoint; keep a boundary anyway.
			if (this.index.checkpoints.length === 0) {
				this.index.checkpoints.push({
					id: randomUUID(),
					prompt: "",
					promptHash: "",
					createdAt: new Date().toISOString(),
					files: {},
				});
			}
			const first = await this.capture(path, 1);
			this.index.tracked[key] = first;
			this.index.first[key] = first;
			const latest = this.index.checkpoints.at(-1);
			if (latest && !latest.files[key]) latest.files[key] = first;
			await this.save();
		});
	}

	/** The files a rewind to this checkpoint would change, without touching anything. */
	plan(checkpointId: string): Promise<RestoreAction[]> {
		return this.enqueue(async () => {
			const checkpoint = this.requireCheckpoint(checkpointId);
			const actions: RestoreAction[] = [];
			for (const [key, first] of Object.entries(this.index.first)) {
				const target = checkpoint.files[key] ?? first;
				const kind = await this.difference(target);
				if (kind) actions.push({ path: target.path, kind });
			}
			return actions;
		});
	}

	/** Put the tracked files back to their state at this checkpoint. */
	restore(checkpointId: string): Promise<RestoreResult> {
		return this.enqueue(async () => {
			const checkpoint = this.requireCheckpoint(checkpointId);
			const restored: string[] = [];
			const failed: RestoreResult["failed"] = [];
			for (const [key, first] of Object.entries(this.index.first)) {
				const target = checkpoint.files[key] ?? first;
				try {
					const kind = await this.difference(target);
					if (!kind) continue;
					if (kind === "delete") {
						await rm(target.path, { force: true });
					} else {
						await this.putBack(target);
					}
					restored.push(target.path);
				} catch (error) {
					failed.push({ path: target.path, message: error instanceof Error ? error.message : String(error) });
				}
			}
			return { restored, failed };
		});
	}

	/** Back up the file when it changed since the version the store last saw. */
	private async captureIfChanged(previous: FileVersion): Promise<FileVersion> {
		const info = await fileInfo(previous.path);
		if (!info) return previous.exists ? this.capture(previous.path, previous.version + 1) : previous;
		if (previous.exists && info.size === previous.size && info.mtimeMs === previous.mtimeMs) return previous;
		return this.capture(previous.path, previous.version + 1);
	}

	/** Copy a file aside, or record that it did not exist. */
	private async capture(path: string, version: number): Promise<FileVersion> {
		const info = await fileInfo(path);
		if (!info) return { path, version, exists: false, size: 0, mtimeMs: 0, mode: 0 };
		const backupPath = this.backupPath(path, version);
		try {
			await copyFile(path, backupPath);
		} catch (error) {
			if (!isMissing(error)) throw error;
			await mkdir(dirname(backupPath), { recursive: true });
			await copyFile(path, backupPath);
		}
		return { path, version, exists: true, ...info };
	}

	/** Whether the file on disk differs from a recorded version. */
	private async difference(target: FileVersion): Promise<RestoreAction["kind"] | undefined> {
		const info = await fileInfo(target.path);
		if (!target.exists) return info ? "delete" : undefined;
		if (!info) return "restore";
		if (info.size === target.size && info.mtimeMs === target.mtimeMs) return undefined;
		if (info.size !== target.size) return "restore";
		const backupPath = this.backupPath(target.path, target.version);
		return (await sameContent(target.path, backupPath)) ? undefined : "restore";
	}

	/** Copy a backup over the file it came from. */
	private async putBack(target: FileVersion): Promise<void> {
		const backupPath = this.backupPath(target.path, target.version);
		try {
			await copyFile(backupPath, target.path);
		} catch (error) {
			if (!isMissing(error)) throw error;
			await mkdir(dirname(target.path), { recursive: true });
			await copyFile(backupPath, target.path);
		}
		await chmod(target.path, target.mode);
	}

	/** The name of a backup file. It depends only on the path and the version. */
	private backupName(path: string, version: number): string {
		const name = createHash("sha256").update(pathKey(path)).digest("hex").slice(0, 16);
		return `${name}@v${version}`;
	}

	private backupPath(path: string, version: number): string {
		return join(this.backups, this.backupName(path, version));
	}

	private requireCheckpoint(checkpointId: string): Checkpoint {
		const checkpoint = this.index.checkpoints.find((candidate) => candidate.id === checkpointId);
		if (!checkpoint) throw new Error("The selected checkpoint was not found");
		return checkpoint;
	}

	/** Remove backups that no remaining checkpoint can reach. */
	private async prune(): Promise<void> {
		const keep = new Set<string>();
		for (const version of [...Object.values(this.index.first), ...Object.values(this.index.tracked)]) {
			keep.add(this.backupName(version.path, version.version));
		}
		for (const checkpoint of this.index.checkpoints) {
			for (const version of Object.values(checkpoint.files)) {
				keep.add(this.backupName(version.path, version.version));
			}
		}
		const entries = await readdir(this.backups);
		await Promise.all(
			entries.filter((name) => !keep.has(name)).map((name) => rm(join(this.backups, name), { force: true })),
		);
	}

	private async save(): Promise<void> {
		const path = join(this.directory, "index.json");
		const temporary = `${path}.tmp`;
		await writeFile(temporary, `${JSON.stringify(this.index, null, 2)}\n`, "utf-8");
		await rename(temporary, path);
	}

	/** Run store operations one at a time; tool calls and message boundaries can overlap. */
	private enqueue<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.tail.then(operation, operation);
		this.tail = result.then(
			() => {},
			() => {},
		);
		return result;
	}
}
