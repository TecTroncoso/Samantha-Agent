/**
 * Model profiles: named model and thinking-level assignments per role.
 *
 * A profile assigns a model and a thinking level to each role: `orchestrator` for the session
 * itself, and a role name for each subagent. The selected profile lives in `profiles.json` in the
 * agent directory.
 *
 * Two shapes are accepted, both of them from Gentle Shell:
 *
 *     { "kind": "gentle-pi.agent_model_profiles", "version": 1, "active": "name",
 *       "profiles": { "name": { "orchestrator": { ... }, "explore": { ... } } } }
 *
 *     { "kind": "gentle-pi.agent_model_profile", "version": 1, "name": "name",
 *       "config": { "orchestrator": { ... }, "explore": { ... } } }
 *
 * A single-profile file is selected even without an `active` marker, so an exported profile can be
 * dropped in as it is. A store with several profiles applies the one `active` names.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** The role whose assignment configures the session itself. */
export const ORCHESTRATOR_ROLE = "orchestrator";

/** The levels a profile can assign, checked against the values the agent core accepts. */
export const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const STORE_KIND = "gentle-pi.agent_model_profiles";
const EXPORT_KIND = "gentle-pi.agent_model_profile";

/** The model and thinking level of one role in a profile. */
export interface ProfileAssignment {
	model?: string;
	thinking?: ThinkingLevel;
}

/** One named profile: per-role model and thinking assignments. */
export interface Profile {
	name: string;
	/** The role to its assignment, e.g. "explore" -> { model: "provider/model", thinking: "high" }. */
	config: Record<string, ProfileAssignment>;
}

/** The profiles of a session and the name of the selected one. */
export interface ProfileSet {
	profiles: Profile[];
	active?: string;
	errors: string[];
}

/** The path of the profiles file. */
export function profilesPath(): string {
	return join(getAgentDir(), "profiles.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One assignment, with every value that is not usable ignored instead of kept as a broken model. */
function parseAssignment(value: unknown): ProfileAssignment | undefined {
	if (!isRecord(value)) return undefined;
	const model = typeof value.model === "string" && value.model.trim().length > 0 ? value.model.trim() : undefined;
	const thinking =
		typeof value.thinking === "string" && (THINKING_LEVELS as string[]).includes(value.thinking)
			? (value.thinking as ThinkingLevel)
			: undefined;
	if (model === undefined && thinking === undefined) return undefined;
	return { model, thinking };
}

/** The assignments of one profile, with unusable roles and values dropped. */
function parseConfig(value: unknown): Record<string, ProfileAssignment> | undefined {
	if (!isRecord(value)) return undefined;
	const config: Record<string, ProfileAssignment> = {};
	for (const [rawRole, rawAssignment] of Object.entries(value)) {
		const role = rawRole.trim();
		if (role.length === 0) continue;
		const assignment = parseAssignment(rawAssignment);
		if (assignment) config[role] = assignment;
	}
	return Object.keys(config).length > 0 ? config : undefined;
}

/** The result of reading the file: the usable profiles plus what could not be used. */
function parseProfilesFile(value: unknown, path: string): ProfileSet {
	if (!isRecord(value)) {
		return { profiles: [], errors: [`${path} is not a JSON object.`] };
	}
	const errors: string[] = [];

	// A Gentle Shell export names one profile and carries its config directly.
	if (value.kind === EXPORT_KIND) {
		if (typeof value.name !== "string" || value.name.trim().length === 0) {
			return { profiles: [], errors: [`${path} has no profile name.`] };
		}
		const config = parseConfig(value.config);
		if (!config) return { profiles: [], errors: [`${path} has no usable role assignment.`] };
		const name = value.name.trim();
		return { profiles: [{ name, config }], active: name, errors };
	}

	if (value.kind !== undefined && value.kind !== STORE_KIND) {
		return { profiles: [], errors: [`${path} is not a model profile file.`] };
	}
	if (!isRecord(value.profiles)) {
		return { profiles: [], errors: [`${path} has no profiles object.`] };
	}

	const profiles: Profile[] = [];
	for (const [rawName, rawConfig] of Object.entries(value.profiles)) {
		const name = rawName.trim();
		const config = parseConfig(rawConfig);
		if (name.length === 0 || !config) {
			errors.push(`Profile "${rawName}" in ${path} has no usable role assignment and was ignored.`);
			continue;
		}
		profiles.push({ name, config });
	}
	if (profiles.length === 0) {
		return { profiles: [], errors };
	}

	if (value.active !== undefined) {
		if (typeof value.active !== "string" || !profiles.some((profile) => profile.name === value.active)) {
			errors.push(`The active profile "${String(value.active)}" in ${path} does not exist.`);
			return { profiles, errors };
		}
		return { profiles, active: value.active, errors };
	}
	// An export normally carries one profile; selecting it removes the need to edit the file.
	if (profiles.length === 1) return { profiles, active: profiles[0].name, errors };
	errors.push(`${path} defines ${profiles.length} profiles; set "active" to the one to use.`);
	return { profiles, errors };
}

/** Read the profiles file. A missing file is an empty set, not an error. */
export function loadProfiles(): ProfileSet {
	const path = profilesPath();
	if (!existsSync(path)) return { profiles: [], errors: [] };
	let text: string;
	try {
		text = readFileSync(path, "utf-8");
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { profiles: [], errors: [`Could not read ${path}: ${message}`] };
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { profiles: [], errors: [`${path} is not valid JSON.`] };
	}
	return parseProfilesFile(value, path);
}

/** The profile to apply, or `undefined` when the file names none. */
export function selectProfile(set: ProfileSet): Profile | undefined {
	if (set.active === undefined) return undefined;
	return set.profiles.find((profile) => profile.name === set.active);
}

/** Write the profiles back to `profiles.json`, keeping which profile is active. */
export function saveProfiles(profiles: Profile[], active: string | undefined): void {
	const path = profilesPath();
	mkdirSync(dirname(path), { recursive: true });
	const map: Record<string, Profile["config"]> = {};
	for (const profile of profiles) map[profile.name] = profile.config;
	const body = { kind: STORE_KIND, version: 1, active, profiles: map };
	writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, "utf-8");
}
