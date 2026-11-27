/**
 * Notifications.
 *
 * The agent tells the user when something needs their attention: a run that took a while ends, a
 * permission is asked, or a background task ends. The notification is an escape sequence the
 * terminal turns into a system notification, so the user can look away while the agent works.
 *
 * The settings live in `notifications.json` in the agent directory:
 *
 *   {
 *     "enabled": true,
 *     "onRunEnd": true,
 *     "onPermission": true,
 *     "onBackgroundTask": true,
 *     "minRunSeconds": 30
 *   }
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** The settings of the notifications. */
interface NotificationSettings {
	enabled: boolean;
	/** Notify when a run that took at least `minRunSeconds` ends. */
	onRunEnd: boolean;
	/** Notify when the agent asks for a permission. */
	onPermission: boolean;
	/** Notify when a background task ends. */
	onBackgroundTask: boolean;
	/** How long a run must take before its end is worth a notification. */
	minRunSeconds: number;
}

const DEFAULTS: NotificationSettings = {
	enabled: true,
	onRunEnd: true,
	onPermission: true,
	onBackgroundTask: true,
	minRunSeconds: 30,
};

/** The file the settings are read from. */
function settingsPath(): string {
	return join(getAgentDir(), "notifications.json");
}

/** Read the settings, with the defaults for what the file does not say. */
function loadSettings(): NotificationSettings {
	const path = settingsPath();
	if (!existsSync(path)) return { ...DEFAULTS };
	try {
		const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<NotificationSettings>;
		return {
			enabled: parsed.enabled ?? DEFAULTS.enabled,
			onRunEnd: parsed.onRunEnd ?? DEFAULTS.onRunEnd,
			onPermission: parsed.onPermission ?? DEFAULTS.onPermission,
			onBackgroundTask: parsed.onBackgroundTask ?? DEFAULTS.onBackgroundTask,
			minRunSeconds: parsed.minRunSeconds ?? DEFAULTS.minRunSeconds,
		};
	} catch {
		return { ...DEFAULTS };
	}
}

/** Write the settings back to the file. */
function saveSettings(settings: NotificationSettings): void {
	writeFileSync(settingsPath(), `${JSON.stringify(settings, null, 2)}\n`, "utf-8");
}

/** Tell the terminal to show a notification. */
function emitNotification(ctx: ExtensionContext | undefined, message: string): void {
	// Only an interactive terminal can show a notification. In print, JSON, or RPC mode the escape
	// sequence would end up in the output the caller reads.
	if (!ctx || ctx.mode !== "tui") return;
	// A message with control characters would let a tool call inject its own escape sequences.
	const clean = message.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
	if (!clean) return;
	// OSC 9, which Windows Terminal and the terminals that support it turn into a system
	// notification. The BEL that ends it also rings on the terminals that do not.
	process.stdout.write(`\x1b]9;Samantha: ${clean}\x07`);
}

/** How long a run took, in whole seconds. */
function secondsSince(start: number | undefined): number {
	return start === undefined ? 0 : Math.round((Date.now() - start) / 1000);
}

export default function notificationsExtension(pi: ExtensionAPI): void {
	let runStartedAt: number | undefined;
	/** The context of the last event, used by the events that arrive through the bus. */
	let lastCtx: ExtensionContext | undefined;

	pi.on("session_start", async (_event, ctx) => {
		lastCtx = ctx;
	});

	pi.on("before_agent_start", async (_event, ctx) => {
		lastCtx = ctx;
	});

	pi.on("agent_start", async (_event, ctx) => {
		lastCtx = ctx;
		runStartedAt = Date.now();
	});

	pi.on("tool_call", async (_event, ctx) => {
		lastCtx = ctx;
	});

	pi.on("agent_end", async (_event, ctx) => {
		lastCtx = ctx;
		const settings = loadSettings();
		if (!settings.enabled || !settings.onRunEnd) return;
		const seconds = secondsSince(runStartedAt);
		runStartedAt = undefined;
		if (seconds < settings.minRunSeconds) return;
		emitNotification(ctx, `Run finished in ${seconds}s`);
	});

	// The permission gate and the background tasks publish on the bus, so the notification does
	// not depend on who emitted it.
	pi.events.on("samantha:notification", (data) => {
		const settings = loadSettings();
		if (!settings.enabled || !settings.onPermission) return;
		const { message } = data as { message?: string };
		if (message) emitNotification(lastCtx, message);
	});

	pi.events.on("samantha:background_task_finished", (data) => {
		const settings = loadSettings();
		if (!settings.enabled || !settings.onBackgroundTask) return;
		const { id, command, exitCode } = data as { id?: string; command?: string; exitCode?: number };
		const what = command ?? id ?? "Background task";
		emitNotification(lastCtx, `${what} finished${exitCode === undefined ? "" : ` (code ${exitCode})`}`);
	});

	pi.registerCommand("notifications", {
		description: "Show the notification settings, or turn them on and off",
		handler: async (args, ctx) => {
			const [command, value] = args.trim().split(/\s+/);
			const settings = loadSettings();

			if (command === "on" || command === "off") {
				settings.enabled = command === "on";
				saveSettings(settings);
				ctx.ui.notify(`Notifications ${settings.enabled ? "enabled" : "disabled"}.`, "info");
				return;
			}
			if (command === "min") {
				const seconds = Number.parseInt(value ?? "", 10);
				if (!Number.isFinite(seconds) || seconds < 0) {
					ctx.ui.notify("Usage: /notifications min <seconds>", "error");
					return;
				}
				settings.minRunSeconds = seconds;
				saveSettings(settings);
				ctx.ui.notify(`A run is reported when it takes at least ${seconds}s.`, "info");
				return;
			}
			if (command === "test") {
				emitNotification(ctx, "This is what a notification looks like");
				ctx.ui.notify("Test notification sent.", "info");
				return;
			}

			ctx.ui.notify(
				[
					`Notifications: ${settings.enabled ? "enabled" : "disabled"}`,
					`Run end: ${settings.onRunEnd ? "yes" : "no"} (at least ${settings.minRunSeconds}s)`,
					`Permission: ${settings.onPermission ? "yes" : "no"}`,
					`Background task: ${settings.onBackgroundTask ? "yes" : "no"}`,
					"Use /notifications on|off, /notifications min <seconds>, or /notifications test.",
				].join("\n"),
				"info",
			);
		},
	});
}
