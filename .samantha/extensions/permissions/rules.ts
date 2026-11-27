/**
 * Loading and merging of the permission rule files.
 */

import { readFileSync } from "node:fs";
import type {
	ExternalDirectoryBehavior,
	PatchOperation,
	PermissionBehavior,
	PermissionRule,
	RuleOrigin,
} from "./types.ts";

/** The behavior used when no rule matches. */
export const FALLBACK_BEHAVIOR: PermissionBehavior = "allow";

/** The behavior used for paths outside the allowed directories when the file does not say. */
export const DEFAULT_EXTERNAL_BEHAVIOR: ExternalDirectoryBehavior = "ask";

/** A group of rules that came from one place. */
export interface RuleSet {
	rules: PermissionRule[];
	/** The rules that no other rule can override. */
	lockedRules: PermissionRule[];
	/** Behavior for calls no rule in this set matches. */
	defaultBehavior?: PermissionBehavior;
	/** What happens with a path outside the allowed directories. */
	externalBehavior?: ExternalDirectoryBehavior;
	/** The directories the agent may work in, next to the project itself. */
	directories?: string[];
	/** Files the rules came from, for the report. */
	sources: string[];
}

const BEHAVIORS: PermissionBehavior[] = ["allow", "deny", "ask"];

const EXTERNAL_BEHAVIORS: ExternalDirectoryBehavior[] = ["allow", "deny", "ask"];

const PATCH_OPERATIONS: PatchOperation[] = ["add", "update", "delete", "move"];

/** Read one rule from a configuration file. Returns the problems found instead of the rule. */
function parseRule(value: unknown, origin: RuleOrigin): { rule?: PermissionRule; error?: string } {
	if (typeof value !== "object" || value === null) {
		return { error: "each rule must be an object" };
	}
	const entry = value as Record<string, unknown>;
	if (typeof entry.tool !== "string" || entry.tool.trim() === "") {
		return { error: 'each rule needs a non-empty "tool"' };
	}
	if (typeof entry.behavior !== "string" || !BEHAVIORS.includes(entry.behavior as PermissionBehavior)) {
		return { error: `rule for tool "${entry.tool}" needs a "behavior" of allow, deny, or ask` };
	}
	if (entry.pattern !== undefined && typeof entry.pattern !== "string") {
		return { error: `rule for tool "${entry.tool}" has a "pattern" that is not a string` };
	}
	if (
		entry.operation !== undefined &&
		(typeof entry.operation !== "string" || !PATCH_OPERATIONS.includes(entry.operation as PatchOperation))
	) {
		return { error: `rule for tool "${entry.tool}" has an "operation" of add, update, delete, or move` };
	}
	if (entry.locked !== undefined && typeof entry.locked !== "boolean") {
		return { error: `rule for tool "${entry.tool}" has a "locked" that is not true or false` };
	}
	return {
		rule: {
			tool: entry.tool.trim(),
			pattern: entry.pattern as string | undefined,
			operation: entry.operation as PatchOperation | undefined,
			behavior: entry.behavior as PermissionBehavior,
			origin,
			...(entry.locked === true ? { locked: true } : {}),
		},
	};
}

/** Read the rules from one permissions file. */
export function loadPermissionsFile(filePath: string, origin: RuleOrigin): { set: RuleSet; errors: string[] } {
	const errors: string[] = [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(filePath, "utf-8"));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			set: { rules: [], lockedRules: [], sources: [filePath] },
			errors: [`could not read ${filePath}: ${message}`],
		};
	}

	if (typeof parsed !== "object" || parsed === null) {
		return {
			set: { rules: [], lockedRules: [], sources: [filePath] },
			errors: [`${filePath} must contain a JSON object`],
		};
	}

	const file = parsed as Record<string, unknown>;
	const rules: PermissionRule[] = [];
	const lockedRules: PermissionRule[] = [];
	const rawRules = file.rules;
	if (rawRules !== undefined) {
		if (!Array.isArray(rawRules)) {
			errors.push(`${filePath}: "rules" must be an array`);
		} else {
			for (const rawRule of rawRules) {
				const { rule, error } = parseRule(rawRule, origin);
				if (rule) {
					if (rule.locked) lockedRules.push(rule);
					else rules.push(rule);
				}
				if (error) errors.push(`${filePath}: ${error}`);
			}
		}
	}

	let defaultBehavior: PermissionBehavior | undefined;
	if (file.default !== undefined) {
		if (typeof file.default === "string" && BEHAVIORS.includes(file.default as PermissionBehavior)) {
			defaultBehavior = file.default as PermissionBehavior;
		} else {
			errors.push(`${filePath}: "default" must be allow, deny, or ask`);
		}
	}

	let externalBehavior: ExternalDirectoryBehavior | undefined;
	if (file.externalDirectory !== undefined) {
		if (
			typeof file.externalDirectory === "string" &&
			EXTERNAL_BEHAVIORS.includes(file.externalDirectory as ExternalDirectoryBehavior)
		) {
			externalBehavior = file.externalDirectory as ExternalDirectoryBehavior;
		} else {
			errors.push(`${filePath}: "externalDirectory" must be allow, deny, or ask`);
		}
	}

	let directories: string[] | undefined;
	if (file.directories !== undefined) {
		if (!Array.isArray(file.directories) || file.directories.some((entry) => typeof entry !== "string")) {
			errors.push(`${filePath}: "directories" must be an array of paths`);
		} else {
			directories = file.directories as string[];
		}
	}

	return {
		set: { rules, lockedRules, defaultBehavior, externalBehavior, directories, sources: [filePath] },
		errors,
	};
}

/**
 * Merge rule sets into one list, highest priority first.
 *
 * The first set wins for the default behavior, and rules are evaluated in the merged order, so
 * the first matching rule decides. The locked rules come before every other rule, so no rule can
 * hide them.
 */
export function mergeRuleSets(sets: RuleSet[]): RuleSet {
	const merged: RuleSet = { rules: [], lockedRules: [], sources: [] };
	for (const set of sets) {
		merged.lockedRules.push(...set.lockedRules);
		merged.rules.push(...set.rules);
		merged.sources.push(...set.sources);
		if (merged.defaultBehavior === undefined && set.defaultBehavior !== undefined) {
			merged.defaultBehavior = set.defaultBehavior;
		}
		if (merged.externalBehavior === undefined && set.externalBehavior !== undefined) {
			merged.externalBehavior = set.externalBehavior;
		}
		if (set.directories) merged.directories = [...(merged.directories ?? []), ...set.directories];
	}
	return merged;
}
