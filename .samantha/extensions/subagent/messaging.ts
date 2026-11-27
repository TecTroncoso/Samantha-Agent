/**
 * The protocol between a background subagent and its parent.
 *
 * A child can notify the parent of something, or ask it a question and wait for the answer. The
 * frames are bounded and correlated, so a noisy or broken child cannot flood the parent, and a
 * late answer always knows which question it belongs to.
 *
 * The vocabulary is closed: a rejection carries one of a few known reasons, never the text of
 * whatever the parent happened to be doing.
 */

export const CHILD_MESSAGE_MAX_BYTES = 8 * 1024;
export const CHILD_MESSAGE_MAX_INFLIGHT = 8;
export const CHILD_MESSAGE_TIMEOUT_MS = 2_000;
export const CHILD_QUERY_MAX_INFLIGHT = 4;
// A busy parent answers after its current model call and tool batch, which routinely takes one
// to two minutes. The child's query is an in-flight tool call meanwhile.
export const CHILD_QUERY_TIMEOUT_MS = 120_000;
/** How long a steer may wait for the child to acknowledge it. */
export const CHILD_STEER_TIMEOUT_MS = 10_000;
/** What the child reads when the deadline passes. */
export const CHILD_QUERY_TIMEOUT_ERROR =
	"Parent query timed out: the parent did not answer in time. A late answer may still arrive as a message; continue with work that does not depend on it and state the open question in your report.";

export interface NotificationFrame {
	id: string;
	kind: "notification";
	message: string;
}

export interface QueryFrame {
	id: string;
	kind: "query";
	message: string;
}

export type ChildFrame = NotificationFrame | QueryFrame;

interface AckFrame {
	id: string;
	accepted: boolean;
	error?: string;
}

type ReplyFrame = { id: string; message: string } | { id: string; error: string };

/** The endpoint the child talks to the parent through. */
export interface IpcEndpoint {
	connected?: boolean;
	send(message: unknown, callback?: (error: Error | null) => void): boolean;
	on(event: "message" | "disconnect", listener: (...args: unknown[]) => void): unknown;
}

type Cancel = () => void;
type Schedule = (fn: () => void, ms: number) => Cancel;
type Pending<T> = { resolve: (value: T) => void; reject: (error: Error) => void; cancel: Cancel };

function record(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key));
}

function wellFormedUnicode(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (index + 1 >= value.length || next < 0xdc00 || next > 0xdfff) return false;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) return false;
	}
	return true;
}

function boundedText(value: unknown, maxBytes: number): value is string {
	return typeof value === "string" && wellFormedUnicode(value) && Buffer.byteLength(value, "utf8") <= maxBytes;
}

function validCorrelation(value: unknown, prefix: "n" | "q" | "s"): value is string {
	if (typeof value !== "string" || !new RegExp(`^${prefix}[1-9]\\d{0,15}$`).test(value)) return false;
	const counter = Number(value.slice(1));
	return Number.isSafeInteger(counter) && counter > 0;
}

export function validChildId(value: unknown): value is string {
	return validCorrelation(value, "n");
}

export function validChildQueryId(value: unknown): value is string {
	return validCorrelation(value, "q");
}

/** A steer the parent sent to the child, with its own correlation space. */
export interface SteerFrame {
	id: string;
	kind: "steer";
	message: string;
}

export function validSteerId(value: unknown): value is string {
	return validCorrelation(value, "s");
}

/** Parse a steer frame from the parent. */
export function parseSteerFrame(value: unknown): SteerFrame | undefined {
	if (!record(value) || !exact(value, ["id", "kind", "message"])) return undefined;
	if (value.kind !== "steer") return undefined;
	if (!validSteerId(value.id)) return undefined;
	if (!validChildMessage(value.message)) return undefined;
	return { id: value.id, kind: "steer", message: value.message };
}

/** Parse an acknowledgement of a steer. */
export function parseSteerAck(value: unknown): { id: string; accepted: boolean; error?: string } | undefined {
	if (!record(value) || !exact(value, ["id", "kind", "accepted", "error"])) return undefined;
	if (value.kind !== "ack" || typeof value.accepted !== "boolean") return undefined;
	if (!validSteerId(value.id)) return undefined;
	if (value.accepted && value.error !== undefined) return undefined;
	if (value.error !== undefined && !boundedText(value.error, 256)) return undefined;
	return {
		id: value.id,
		accepted: value.accepted,
		...(typeof value.error === "string" ? { error: value.error } : {}),
	};
}

export function validChildMessage(value: unknown): value is string {
	return boundedText(value, CHILD_MESSAGE_MAX_BYTES);
}

/** Parse a frame that came from a child. */
export function parseChildFrame(value: unknown): { frame?: ChildFrame; id?: string; error?: string } {
	if (!record(value)) return { error: "invalid child IPC frame" };
	const id = validChildQueryId(value.id) || validChildId(value.id) ? value.id : undefined;
	if (!exact(value, ["id", "kind", "message"])) {
		return { ...(id === undefined ? {} : { id }), error: "invalid child IPC frame" };
	}
	if (id === undefined) return { error: "invalid child IPC correlation" };
	if (value.kind !== "notification" && value.kind !== "query") return { id, error: "unsupported child IPC kind" };
	if ((value.kind === "notification" && !validChildId(id)) || (value.kind === "query" && !validChildQueryId(id))) {
		return { id, error: "invalid child IPC correlation" };
	}
	if (!validChildMessage(value.message)) return { id, error: "invalid child IPC message" };
	return { frame: { id, kind: value.kind, message: value.message } as ChildFrame };
}

function parseAck(value: unknown): AckFrame | undefined {
	if (
		!record(value) ||
		!exact(value, ["id", "kind", "accepted", "error"]) ||
		!validChildId(value.id) ||
		value.kind !== "ack" ||
		typeof value.accepted !== "boolean"
	) {
		return undefined;
	}
	if (value.accepted && value.error !== undefined) return undefined;
	if (value.error !== undefined && !boundedText(value.error, 256)) return undefined;
	return {
		id: value.id,
		accepted: value.accepted,
		...(typeof value.error === "string" ? { error: value.error } : {}),
	};
}

function parseReply(value: unknown): ReplyFrame | undefined {
	if (!record(value) || !validChildQueryId(value.id) || value.kind !== "reply") return undefined;
	if (exact(value, ["id", "kind", "message"]) && validChildMessage(value.message)) {
		return { id: value.id, message: value.message };
	}
	if (exact(value, ["id", "kind", "error"]) && boundedText(value.error, 256))
		return { id: value.id, error: value.error };
	return undefined;
}

/**
 * The child's side of the channel.
 *
 * Admissions make acceptance explicit, but do not imply the parent model read the message or that
 * any later delivery is guaranteed.
 */
export class ChildMessenger {
	private readonly pending = new Map<string, Pending<void>>();
	private readonly queries = new Map<string, Pending<string>>();
	private readonly endpoint: IpcEndpoint;
	private readonly schedule: Schedule;
	private nextId = 0;
	private nextQueryId = 0;
	private closed = false;
	/** What the child does when the parent redirects it. */
	private steerHandler?: (message: string) => void;

	/** Register what happens when the parent sends a steer. */
	onSteer(handler: (message: string) => void): void {
		this.steerHandler = handler;
	}

	constructor(
		endpoint: IpcEndpoint,
		schedule: Schedule = (fn, ms) => {
			const timer = setTimeout(fn, ms);
			timer.unref?.();
			return () => clearTimeout(timer);
		},
	) {
		this.endpoint = endpoint;
		this.schedule = schedule;
		endpoint.on("message", (value) => this.receive(value));
		endpoint.on("disconnect", () => this.close("parent notification channel closed"));
	}

	notify(message: string): Promise<void> {
		if (!this.available()) return Promise.reject(new Error("parent notification channel closed"));
		if (!validChildMessage(message)) {
			return Promise.reject(new Error("message is not well-formed UTF-16 or exceeds 8KiB"));
		}
		if (this.pending.size >= CHILD_MESSAGE_MAX_INFLIGHT) {
			return Promise.reject(new Error("too many pending parent-message admissions"));
		}
		if (this.nextId >= Number.MAX_SAFE_INTEGER)
			return Promise.reject(new Error("parent-message correlation exhausted"));
		return this.send(
			this.pending,
			`n${++this.nextId}`,
			"notification",
			message,
			CHILD_MESSAGE_TIMEOUT_MS,
			"parent-message admission timed out",
		);
	}

	query(message: string): Promise<string> {
		if (!this.available()) return Promise.reject(new Error("parent notification channel closed"));
		if (!validChildMessage(message)) {
			return Promise.reject(new Error("query is not well-formed UTF-16 or exceeds 8KiB"));
		}
		if (this.queries.size >= CHILD_QUERY_MAX_INFLIGHT)
			return Promise.reject(new Error("too many pending parent queries"));
		if (this.nextQueryId >= Number.MAX_SAFE_INTEGER)
			return Promise.reject(new Error("parent query correlation exhausted"));
		return this.send(
			this.queries,
			`q${++this.nextQueryId}`,
			"query",
			message,
			CHILD_QUERY_TIMEOUT_MS,
			CHILD_QUERY_TIMEOUT_ERROR,
		);
	}

	close(reason = "parent notification channel closed"): void {
		if (this.closed) return;
		this.closed = true;
		for (const id of [...this.pending.keys()]) this.settle(this.pending, id, new Error(reason));
		for (const id of [...this.queries.keys()]) this.settle(this.queries, id, new Error(reason));
	}

	private available(): boolean {
		if (!this.closed && this.endpoint.connected !== false) return true;
		this.close("parent notification channel closed");
		return false;
	}

	private send<T>(
		pending: Map<string, Pending<T>>,
		id: string,
		kind: "notification" | "query",
		message: string,
		timeout: number,
		timeoutMessage: string,
	): Promise<T> {
		return new Promise((resolve, reject) => {
			const settle = (error?: Error, reply?: T) => this.settle(pending, id, error, reply);
			const cancel = this.schedule(() => settle(new Error(timeoutMessage)), timeout);
			pending.set(id, { resolve, reject, cancel });
			try {
				this.endpoint.send({ id, kind, message }, (error) => {
					if (error) settle(error);
				});
			} catch (error) {
				settle(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	private receive(value: unknown): void {
		// A steer is not an answer: it is the parent redirecting the child.
		const steer = parseSteerFrame(value);
		if (steer) {
			this.steerHandler?.(steer.message);
			this.endpoint.send({ id: steer.id, kind: "ack", accepted: true }, () => {});
			return;
		}
		const ack = parseAck(value);
		if (ack) {
			this.settle(
				this.pending,
				ack.id,
				ack.accepted ? undefined : new Error(ack.error || "parent rejected notification"),
			);
			return;
		}
		const reply = parseReply(value);
		if (reply) {
			this.settle(
				this.queries,
				reply.id,
				"error" in reply ? new Error(reply.error || "parent rejected query") : undefined,
				"message" in reply ? reply.message : undefined,
			);
		}
	}

	private settle<T>(pending: Map<string, Pending<T>>, id: string, error?: Error, value?: T): void {
		const entry = pending.get(id);
		if (!entry) return;
		pending.delete(id);
		entry.cancel();
		if (error) entry.reject(error);
		else entry.resolve(value as T);
	}
}
