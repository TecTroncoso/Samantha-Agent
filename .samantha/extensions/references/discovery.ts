/**
 * External references.
 *
 * A reference is a named directory outside the project that the agent may consult: the source of a
 * library, the docs of a framework, another checkout of the same project. The references are read
 * from `references.json` in the agent directory and in the project, and the permission gate lets
 * the read-only tools into them without asking, because consulting a library is not a risk.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

/** One external reference. */
export interface Reference {
	/** The short name the agent uses to talk about it. */
	name: string;
	/** The absolute path of the directory. */
	path: string;
	/** What the reference is for, when the file says. */
	description?: string;
}

/** The references of a session and the problems found while loading them. */
export interface ReferenceSet {
	references: Reference[];
	errors: string[];
}

/** The directories the reference files are read from, in increasing precedence. */
function referencePaths(cwd: string): string[] {
	return [join(getAgentDir(), "references.json"), join(cwd, CONFIG_DIR_NAME, "references.json")];
}

/** Read one references file. */
function readReferencesFile(path: string): { entries: Reference[]; errors: string[] } {
	const errors: string[] = [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { entries: [], errors: [`could not read ${path}: ${message}`] };
	}

	if (typeof parsed !== "object" || parsed === null) {
		return { entries: [], errors: [`${path} must contain a JSON object`] };
	}
	const raw = (parsed as Record<string, unknown>).references;
	if (raw === undefined) return { entries: [], errors: [] };
	if (!Array.isArray(raw)) return { entries: [], errors: [`${path}: "references" must be an array`] };

	const base = dirname(path);
	const entries: Reference[] = [];
	for (const item of raw) {
		if (typeof item !== "object" || item === null) {
			errors.push(`${path}: each reference must be an object`);
			continue;
		}
		const entry = item as Record<string, unknown>;
		if (typeof entry.name !== "string" || entry.name.trim() === "" || typeof entry.path !== "string") {
			errors.push(`${path}: each reference needs a "name" and a "path"`);
			continue;
		}
		const directory = isAbsolute(entry.path) ? resolve(entry.path) : resolve(base, entry.path);
		if (!existsSync(directory) || !statSync(directory).isDirectory()) {
			errors.push(`${path}: the directory of "${entry.name}" does not exist: ${directory}`);
			continue;
		}
		entries.push({
			name: entry.name.trim(),
			path: directory,
			...(typeof entry.description === "string" ? { description: entry.description } : {}),
		});
	}
	return { entries, errors };
}

/** Read the references of a session. */
export function loadReferences(cwd: string): ReferenceSet {
	const references: Reference[] = [];
	const errors: string[] = [];
	const seen = new Set<string>();
	for (const path of referencePaths(cwd)) {
		if (!existsSync(path)) continue;
		const { entries, errors: fileErrors } = readReferencesFile(path);
		errors.push(...fileErrors);
		for (const entry of entries) {
			if (seen.has(entry.path)) continue;
			seen.add(entry.path);
			references.push(entry);
		}
	}
	return { references, errors };
}
