/**
 * Skill tool.
 *
 * A skill is a Markdown file with the instructions for one kind of task. The model sees the
 * list of skills with their descriptions and loads the one that matches the task, so the
 * instructions of a skill only cost context when they are actually needed.
 */

import { readFileSync } from "node:fs";
import { type ExtensionAPI, stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const SkillParams = Type.Object({
	name: Type.Optional(
		Type.String({
			description: "Name of the skill to load. Leave it out to list the available skills with their descriptions.",
		}),
	),
});

/** A skill the session can load. */
interface AvailableSkill {
	/** Name of the skill, without the `skill:` command prefix. */
	name: string;
	/** One-line description of what the skill is for. */
	description: string;
	/** Path of the skill file. */
	path: string;
	/** Directory the skill's relative references resolve against. */
	baseDir?: string;
}

/** The skills loaded in this session, as the resource loader reports them. */
function availableSkills(pi: ExtensionAPI): AvailableSkill[] {
	return pi
		.getCommands()
		.filter((command) => command.source === "skill")
		.map((command) => ({
			name: command.name.startsWith("skill:") ? command.name.slice("skill:".length) : command.name,
			description: command.description ?? "",
			path: command.sourceInfo.path,
			baseDir: command.sourceInfo.baseDir,
		}));
}

/** The list of skills, one per line. */
function formatSkillList(skills: AvailableSkill[]): string {
	if (skills.length === 0) return "No skills are loaded in this session.";
	return skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n");
}

export default function skillToolExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "skill",
		label: "skill",
		description:
			"Load a skill: a Markdown file with the instructions for one kind of task. Call it without a name to list the available skills, or with a name to read that skill. Use it when the task matches the description of a skill.",
		promptSnippet: "List the available skills or load one by name",
		promptGuidelines: [
			"Call the skill tool without a name first when you are unsure which skill applies, then load the one that matches the task.",
			"Load a skill before you start the task it covers, and follow its instructions while you work on it.",
		],
		parameters: SkillParams,
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const skills = availableSkills(pi);
			const requested = params.name?.trim();

			if (!requested) {
				return {
					content: [{ type: "text", text: `Available skills:\n\n${formatSkillList(skills)}` }],
					details: { skills: skills.map((skill) => skill.name) },
				};
			}

			const skill = skills.find((candidate) => candidate.name === requested);
			if (!skill) {
				return {
					content: [
						{
							type: "text",
							text: `Error: there is no skill named "${requested}". Available skills:\n\n${formatSkillList(skills)}`,
						},
					],
					isError: true,
					details: undefined,
				};
			}

			try {
				const body = stripFrontmatter(readFileSync(skill.path, "utf-8")).trim();
				const location = skill.baseDir ? `References are relative to ${skill.baseDir}.` : "";
				return {
					content: [
						{
							type: "text",
							text: `<skill name="${skill.name}" location="${skill.path}">\n${location}\n\n${body}\n</skill>`,
						},
					],
					details: { name: skill.name, path: skill.path },
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text", text: `Error: could not read the skill "${skill.name}": ${message}` }],
					isError: true,
					details: undefined,
				};
			}
		},
	});
}
