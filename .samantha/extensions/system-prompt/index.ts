/**
 * Samantha's system prompt.
 *
 * The core of pi builds a generic prompt. This extension replaces its sections with the ones in
 * `system-prompt.md` in the agent directory, so the prompt lives with the rest of Samantha's
 * configuration and the core of the harness stays generic.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir, getDocsPath, getExamplesPath, getReadmePath } from "@earendil-works/pi-coding-agent";

/** The sections of the prompt that the file can replace. */
const SECTION_NAMES = [
	"system",
	"orchestrator",
	"persona",
	"language_and_artifacts",
	"response_discipline",
	"skill_loading",
	"doing_tasks",
	"following_conventions",
	"executing_actions",
	"proactiveness",
	"using_your_tools",
	"tone_and_style",
	"output_efficiency",
	"docs",
] as const;

type SectionName = (typeof SECTION_NAMES)[number];

/** Read one block of the prompt file. The block keeps the text between the tags. */
function readBlock(text: string, name: string): string | undefined {
	const match = new RegExp(`<${name}>\\r?\\n([\\s\\S]*?)\\r?\\n</${name}>`).exec(text);
	return match?.[1].trim();
}

/** The hints for the tools that are active in the session. */
function toolHints(selectedTools: string[]): string {
	const has = (name: string): boolean => selectedTools.includes(name);
	const hasRead = has("read");
	const hasEdit = has("edit");
	const hasWrite = has("write");
	const hasBash = has("bash");
	const hasPowerShell = has("powershell");
	const hasGrep = has("grep");
	const hasFind = has("find");
	const hasLs = has("ls");

	const items: string[] = [];
	const dedicated = hasRead || hasEdit || hasWrite || hasGrep || hasFind || hasLs;
	if (dedicated && (hasBash || hasPowerShell)) {
		const shell = hasBash && hasPowerShell ? "bash or PowerShell" : hasBash ? "bash" : "PowerShell";
		items.push(
			`Do not use ${shell} to run commands when a relevant dedicated tool is provided. Using dedicated tools lets the user understand and review your work.`,
		);
	}
	if (hasRead) items.push("To read files use read instead of cat, head, tail, or sed");
	if (hasEdit) items.push("To edit files use edit instead of sed or awk");
	if (hasWrite) items.push("To create files use write instead of cat with heredoc or echo redirection");
	if (hasFind) items.push("To search for files use find instead of shell find or ls");
	if (hasGrep) items.push("To search file contents use grep instead of shell grep or rg");
	if (hasLs) items.push("To inspect a directory use ls instead of shell ls or dir");
	if (hasBash || hasPowerShell) {
		const shell = hasBash && hasPowerShell ? "bash and PowerShell" : hasBash ? "bash" : "PowerShell";
		items.push(`Reserve ${shell} for system commands and terminal operations that require shell execution.`);
	}
	return items.map((item) => `- ${item}`).join("\n");
}

/** Replace the placeholders of a section with the values of the running session. */
function fillSection(name: SectionName, block: string, selectedTools: string[]): string {
	let filled = block;
	if (name === "using_your_tools") {
		filled = filled.replace("{tool_hints}", toolHints(selectedTools));
	}
	if (name === "docs") {
		filled = filled
			.replace("{readme}", getReadmePath())
			.replace("{docs}", getDocsPath())
			.replace("{examples}", getExamplesPath());
	}
	return filled.replace(/\n{3,}/g, "\n\n").trim();
}

export default function systemPromptExtension(pi: ExtensionAPI): void {
	// The prompt file is read once per session: it does not change while the session runs.
	const promptFile = ((): string | undefined => {
		try {
			return readFileSync(join(getAgentDir(), "system-prompt.md"), "utf-8");
		} catch {
			return undefined;
		}
	})();

	pi.on("before_agent_start", async (event) => {
		if (promptFile === undefined) return;

		const preamble = readBlock(promptFile, "preamble");
		if (preamble) event.systemPromptOptions.preamble = preamble;

		const selectedTools = event.systemPromptOptions.selectedTools;
		for (const name of SECTION_NAMES) {
			const block = readBlock(promptFile, name);
			if (!block) continue;
			event.systemPromptOptions.sections[name] = fillSection(name, block, selectedTools);
		}
	});
}
