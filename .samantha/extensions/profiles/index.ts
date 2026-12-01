/**
 * Model profiles, applied by the orchestrator at the start of a session.
 *
 * The `orchestrator` entry of the selected profile sets the model and the thinking level of the
 * session itself; the other entries are read by the `subagent` extension when it routes each
 * subagent. The profile in `profiles.json` is the configuration, like Gentle Shell applies a
 * profile to the routing it uses, so applying it needs no command.
 *
 * `/profiles` opens a menu to set the model and thinking level of the `orchestrator` and of every
 * subagent, choosing the model from the same registry `/model` shows, and writes `profiles.json`.
 * That is separate from applying the profile: an explicit `--model` on the command line wins over
 * the profile at session start. A subagent process ignores the orchestrator entry: its model was
 * already chosen by the parent, which is the profile's assignment for that agent.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { discoverAgents } from "../subagent/agents.ts";
import {
	loadProfiles,
	ORCHESTRATOR_ROLE,
	type Profile,
	type ProfileAssignment,
	saveProfiles,
	selectProfile,
	THINKING_LEVELS,
} from "./discovery.ts";

/** Whether the process was started with an explicit model, which the profile must not replace. */
function hasExplicitModel(argv: string[]): boolean {
	return argv.some((arg) => arg === "--model" || arg.startsWith("--model="));
}

/** Resolve a profile model reference, which is `provider/model` or an unambiguous model id. */
function findModel(registry: ExtensionContext["modelRegistry"], reference: string) {
	if (reference === "inherit") return undefined;
	const slash = reference.indexOf("/");
	if (slash > 0) {
		return registry.find(reference.slice(0, slash), reference.slice(slash + 1));
	}
	const matches = registry.getAll().filter((model) => model.id === reference);
	return matches.length === 1 ? matches[0] : undefined;
}

/** Apply one profile to the session: the `orchestrator` entry sets model then thinking. */
async function applyProfile(pi: ExtensionAPI, ctx: ExtensionContext, profile: Profile): Promise<void> {
	const orchestrator = profile.config[ORCHESTRATOR_ROLE];
	if (!orchestrator) return;

	if (orchestrator.model && orchestrator.model !== "inherit") {
		const model = findModel(ctx.modelRegistry, orchestrator.model);
		if (!model) {
			ctx.ui.notify(
				`The profile model "${orchestrator.model}" was not found. Write it as "provider/model".`,
				"warning",
			);
		} else if (!(await pi.setModel(model))) {
			ctx.ui.notify(`No credentials are configured for ${model.provider}/${model.id}.`, "warning");
		}
	}
	// The model goes first: the thinking level is clamped to the capabilities of the
	// model that is active when it is set.
	if (orchestrator.thinking) pi.setThinkingLevel(orchestrator.thinking);
}

/** A short rendering of an assignment for a menu line. */
function describe(assignment: ProfileAssignment | undefined, inheritLabel: string): string {
	const model = assignment?.model ?? inheritLabel;
	const thinking = assignment?.thinking ?? "inherit";
	return `${model} · thinking ${thinking}`;
}

/** Ask for a model, `inherit`, or leaving the model unset. */
async function pickModel(
	ctx: ExtensionCommandContext,
	role: string,
	current: string | undefined,
	inheritAllowed: boolean,
): Promise<{ model?: string } | undefined> {
	const available = ctx.modelRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`);
	const keep = current ? `Keep current (${current})` : "Keep current";
	const options = [keep, "Leave model unset"];
	if (inheritAllowed) options.push("inherit (use the parent model)");
	options.push(...available);
	const choice = await ctx.ui.select(`Model for ${role}`, options);
	if (choice === undefined) return undefined;
	if (choice === keep) return { model: current };
	if (choice === "Leave model unset") return { model: undefined };
	if (choice === "inherit (use the parent model)") return { model: "inherit" };
	return { model: choice };
}

/** Ask for a thinking level, or leaving it unset. */
async function pickThinking(
	ctx: ExtensionCommandContext,
	role: string,
	current: ThinkingLevel | undefined,
): Promise<{ thinking?: ThinkingLevel } | undefined> {
	const keep = current ? `Keep current (${current})` : "Keep current";
	const options = [keep, "Leave thinking unset", ...THINKING_LEVELS];
	const choice = await ctx.ui.select(`Thinking level for ${role}`, options);
	if (choice === undefined) return undefined;
	if (choice === keep) return { thinking: current };
	if (choice === "Leave thinking unset") return { thinking: undefined };
	return { thinking: choice as ThinkingLevel };
}

/** Edit the model and thinking level of one role in a working profile. */
async function editRole(ctx: ExtensionCommandContext, profile: Profile, role: string): Promise<void> {
	const assignment = { ...(profile.config[role] ?? {}) };

	const model = await pickModel(ctx, role, assignment.model, role !== ORCHESTRATOR_ROLE);
	if (model === undefined) return;
	assignment.model = model.model;

	const thinking = await pickThinking(ctx, role, assignment.thinking);
	if (thinking === undefined) return;
	assignment.thinking = thinking.thinking;

	// Drop empty keys so an unset value does not linger in profiles.json.
	if (assignment.model === undefined) delete assignment.model;
	if (assignment.thinking === undefined) delete assignment.thinking;
	if (assignment.model === undefined && assignment.thinking === undefined) delete profile.config[role];
	else profile.config[role] = assignment;
}

/** The `/profiles` menu: set the model and thinking of the orchestrator and every subagent. */
async function runProfilesMenu(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
	const set = loadProfiles();
	for (const error of set.errors) ctx.ui.notify(error, "warning");

	// Work on a copy; only an explicit Save writes profiles.json.
	const profiles: Profile[] = set.profiles.map((profile) => ({ name: profile.name, config: { ...profile.config } }));
	let activeName = selectProfile(set)?.name;
	if (profiles.length === 0) {
		profiles.push({ name: "opensource", config: {} });
		activeName = "opensource";
	}
	let profile = profiles.find((candidate) => candidate.name === activeName) ?? profiles[0];

	// Pick which profile to edit.
	if (profiles.length > 1 || activeName === undefined) {
		const choice = await ctx.ui.select("Profile", [...profiles.map((candidate) => candidate.name)]);
		if (choice === undefined) return;
		profile = profiles.find((candidate) => candidate.name === choice) ?? profile;
	}

	const inheritLabel = "inherit (parent model)";
	while (true) {
		const agents = discoverAgents(ctx.cwd, "both")
			.agents.map((agent) => agent.name)
			.sort();
		const roles = [ORCHESTRATOR_ROLE, ...agents.filter((name) => name !== ORCHESTRATOR_ROLE)];
		const lines = roles.map((role) => `${role}: ${describe(profile.config[role], inheritLabel)}`);
		const action = await ctx.ui.select(`Profile ${profile.name}`, [...lines, "Save and apply", "Cancel"]);
		if (action === undefined || action === "Cancel") return;
		if (action === "Save and apply") break;

		const role = roles[lines.indexOf(action)];
		if (role === undefined) return;
		await editRole(ctx, profile, role);
	}

	// Replace the edited profile in the store, mark it active, and persist.
	const profilesNext = profiles.map((candidate) => (candidate.name === profile.name ? profile : candidate));
	saveProfiles(profilesNext, profile.name);
	await applyProfile(pi, ctx, profile);
	ctx.ui.notify(`Saved profile "${profile.name}".`, "info");
}

export default function profilesExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		if (process.env.SAMANTHA_SUBAGENT === "1") return;
		if (hasExplicitModel(process.argv)) return;

		const set = loadProfiles();
		for (const error of set.errors) ctx.ui.notify(error, "warning");
		const profile = selectProfile(set);
		if (profile) await applyProfile(pi, ctx, profile);
	});

	pi.registerCommand("profiles", {
		description: "Set the model and thinking level of the orchestrator and each agent",
		handler: async (_args, ctx) => {
			await runProfilesMenu(pi, ctx);
		},
	});
}
