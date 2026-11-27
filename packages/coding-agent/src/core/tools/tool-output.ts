/**
 * Tool output that did not fit in the reply.
 *
 * A tool that shows less than it produced writes the rest to a file and tells the model where it
 * is. The files live under the agent directory, next to the sessions and the settings, and are
 * removed after a week, so a portable setup keeps them with the rest of its state.
 */

import type { WriteStream } from "node:fs";
import { createOutputFileStream } from "../../utils/output-files.ts";

/**
 * Collects tool output line by line, spilling to a file when it grows past the byte cap.
 *
 * The lines that fit the cap stay in memory for the reply. The rest goes to a file, so the model
 * can read what the reply left out. The file holds every line, including the ones shown.
 */
export class ToolOutputSpill {
	private readonly head: string[] = [];
	private headBytes = 0;
	private lineCount = 0;
	private stream: WriteStream | undefined;
	private path: string | undefined;
	private spilled = false;
	private failed = false;
	private readonly prefix: string;
	private readonly maxBytes: number;

	constructor(prefix: string, maxBytes: number) {
		this.prefix = prefix;
		this.maxBytes = maxBytes;
	}

	/** Add one line of output, without its line break. */
	add(line: string): void {
		const size = Buffer.byteLength(line, "utf-8");
		// The first line has no line break before it; every other line has one.
		const lineBytes = size + (this.lineCount > 0 ? 1 : 0);
		this.lineCount++;
		if (this.failed) return;
		let stream = this.stream;
		if (!stream) {
			if (this.headBytes + lineBytes <= this.maxBytes) {
				this.head.push(line);
				this.headBytes += lineBytes;
				return;
			}
			this.startFile();
			stream = this.stream;
			if (!stream) return;
		}
		stream.write(`${line}\n`);
	}

	/** The lines that fit the byte cap, joined the way the tool prints them. */
	get content(): string {
		return this.head.join("\n");
	}

	/** Whether output was left out of the reply. */
	get truncated(): boolean {
		return this.spilled;
	}

	/** How many lines the tool produced. */
	get totalLineCount(): number {
		return this.lineCount;
	}

	/** The file holding the complete output, when there is one. */
	get fullOutputPath(): string | undefined {
		return this.failed ? undefined : this.path;
	}

	/** Finish the file and wait for its content to reach the disk. */
	async close(): Promise<void> {
		const stream = this.stream;
		if (!stream) return;
		this.stream = undefined;
		await new Promise<void>((resolve) => {
			stream.once("error", () => resolve());
			stream.end(() => resolve());
		});
	}

	/**
	 * Open the file that holds the complete output.
	 *
	 * A file that cannot be opened is not worth failing the tool over: the reply still shows what
	 * fits, and the notice about the limit still explains that the output was cut.
	 */
	private startFile(): void {
		let path: string;
		let stream: WriteStream;
		try {
			({ path, stream } = createOutputFileStream(this.prefix, ".txt"));
		} catch {
			this.failed = true;
			return;
		}
		this.path = path;
		this.stream = stream;
		this.spilled = true;
		// The open can fail after the stream was handed over, and an unhandled error would take
		// the process down.
		stream.on("error", () => {
			this.failed = true;
		});
		for (const line of this.head) stream.write(`${line}\n`);
	}
}
