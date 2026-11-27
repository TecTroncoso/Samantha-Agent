/**
 * Loading of the hook definitions.
 *
 * The hooks live in `hooks.json` in the portable configuration, the same place as the permission
 * rules and the language servers. A hook runs a shell command, so the project file only counts
 * when the project is trusted.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { HookDefinition, HookEventName, HookOrigin } from "./types.ts";

/** The events a hook can be attached to. */
export const HOOK_EVENTS: HookEventName[] = [
	"PreToolUse",
	"PostToolUse",
	"UserPromptSubmit",
	"SessionStart",
	"Stop",
	"PreCompact",
	"SessionEnd",
	"SubagentStop",
	"TaskCreated",
	"InstructionsLoaded",
	"Notification",
];

/** How long a hook command may run when the definition does not say. */
export const DEFAULT_TIMEOUT_SECONDS = 10;

/** The hooks of one session and the problems found while loading them. */
export interface HookConfig {
	hooks: HookDefinition[];
	errors: string[];
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The paths searched for a hooks.json file, in increasing precedence. */
export function hookConfigPaths(cwd: string, agentDir = getAgentDir(), projectTrusted = true): string[] {
	const globalPath = resolve(join(agentDir, "hooks.json"));
	// A portable agent directory can live inside the project, so its hooks are project-owned and
	// must not bypass the project trust decision.
	const paths = projectTrusted || !isInsideProject(cwd, globalPath) ? [globalPath] : [];
	if (projectTrusted) paths.push(resolve(join(cwd, ".samantha", "hooks.json")));
	return [...new Set(paths)];
}

/** Whether a path belongs to the project tree. */
function isInsideProject(cwd: string, path: string): boolean {
	const relativePath = relative(resolve(cwd), resolve(path));
	return (
		relativePath === "" ||
		(relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
	);
}

/** Read the hooks of one configuration file. */
function readHookFile(path: string, origin: HookOrigin): { hooks: HookDefinition[]; errors: string[] } {
	if (!existsSync(path)) return { hooks: [], errors: [] };

	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { hooks: [], errors: [`could not read the hooks in ${path}: ${detail}`] };
	}

	if (!isRecord(parsed)) {
		return { hooks: [], errors: [`${path} must contain a JSON object`] };
	}

	const errors: string[] = [];
	const hooks: HookDefinition[] = [];
	const events = parsed.hooks;
	if (events === undefined) return { hooks, errors };
	if (!isRecord(events)) {
		return { hooks, errors: [`${path}: "hooks" must be an object`] };
	}

	for (const [eventName, entries] of Object.entries(events)) {
		if (!HOOK_EVENTS.includes(eventName as HookEventName)) {
			errors.push(`${path}: unknown hook event "${eventName}"`);
			continue;
		}
		if (!Array.isArray(entries)) {
			errors.push(`${path}: the "${eventName}" hooks must be an array`);
			continue;
		}
		for (const entry of entries) {
			const hook = parseHook(entry, eventName as HookEventName, origin);
			if (hook) hooks.push(hook);
			else errors.push(`${path}: the "${eventName}" hooks must be objects with a "command"`);
		}
	}

	return { hooks, errors };
}

/** Read one hook definition at the configuration boundary. */
function parseHook(value: unknown, event: HookEventName, origin: HookOrigin): HookDefinition | undefined {
	if (!isRecord(value)) return undefined;
	if (typeof value.command !== "string" || value.command.trim() === "") return undefined;
	if (value.matcher !== undefined && typeof value.matcher !== "string") return undefined;
	if (
		value.timeout !== undefined &&
		(typeof value.timeout !== "number" || !Number.isFinite(value.timeout) || value.timeout <= 0)
	) {
		return undefined;
	}
	return {
		event,
		command: value.command,
		...(typeof value.matcher === "string" && value.matcher.trim() !== "" ? { matcher: value.matcher.trim() } : {}),
		...(typeof value.timeout === "number" ? { timeoutSeconds: value.timeout } : {}),
		origin,
	};
}

/** Read the hooks of every configuration file, project first. */
export function loadHookConfig(cwd: string, agentDir = getAgentDir(), projectTrusted = true): HookConfig {
	const hooks: HookDefinition[] = [];
	const errors: string[] = [];
	const globalPath = resolve(join(agentDir, "hooks.json"));
	const projectPath = resolve(join(cwd, ".samantha", "hooks.json"));

	const files: Array<{ path: string; origin: HookOrigin }> = [];
	// The portable directory can be the project's own `.samantha`, so the same file is read once
	// and counted as project-owned.
	if (projectPath === globalPath) {
		files.push({ path: projectPath, origin: "project" });
	} else {
		if (projectTrusted || !isInsideProject(cwd, globalPath)) files.push({ path: globalPath, origin: "user" });
		if (projectTrusted) files.push({ path: projectPath, origin: "project" });
	}

	for (const file of files) {
		const loaded = readHookFile(file.path, file.origin);
		hooks.push(...loaded.hooks);
		errors.push(...loaded.errors);
	}
	return { hooks, errors };
}
