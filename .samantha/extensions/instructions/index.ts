/**
 * The instruction files that the core does not load.
 *
 * The core loads the instruction file of the working directory and of its ancestors: AGENTS.md
 * or CLAUDE.md. This extension adds the rest of what Claude Code and OpenCode load:
 *
 *   - The personal file of a directory (AGENTS.local.md, CLAUDE.local.md), the instructions a
 *     user keeps out of the repository.
 *   - The rules of a directory (`.samantha/rules/*.md`, `.claude/rules/*.md`). A rule without a
 *     `paths` frontmatter always applies and joins the project context of the system prompt.
 *   - A rule with a `paths` frontmatter applies only to the files it names. It waits until the
 *     agent touches one of them, and then arrives as a message, the same way the nested
 *     instructions do.
 *   - The files an instruction file includes with an `@path` reference, which are expanded when
 *     the file is read.
 *
 * The instructions of the agent directory and of the ancestors of the working directory are
 * loaded, the same way the core loads them.
 */

import { relative, resolve } from "node:path";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { getAgentDir, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { patchTargets, patchTextOf } from "../permissions/patch-targets.ts";
import { type CollectedInstructions, collectInstructions, expandFile, ruleApplies } from "./discovery.ts";

const MESSAGE_TYPE = "samantha-instruction-rules";

/** The tools that name a file or a directory the rules can apply to. */
const PATH_TOOLS = ["read", "edit", "write", "grep", "find", "ls"] as const;

/** The files a tool call touches. */
function touchedPaths(event: ToolCallEvent, cwd: string): string[] {
	const input = event.input as Record<string, unknown>;
	if (event.toolName === "patch") {
		const patchText = patchTextOf(input);
		if (patchText === undefined) return [];
		return patchTargets(patchText).map((target) => resolve(cwd, target.path));
	}
	if (!PATH_TOOLS.some((tool) => isToolCallEventType(tool, event))) return [];
	const rawPath = input.path;
	if (typeof rawPath !== "string" || rawPath.length === 0) return [];
	return [resolve(cwd, rawPath)];
}

export default function instructionsExtension(pi: ExtensionAPI): void {
	let instructions: CollectedInstructions = { files: [], scopedRules: [] };
	let loadedCwd: string | undefined;
	/** The rules already sent, so a rule does not arrive twice. */
	const sent = new Set<string>();

	function ensureLoaded(cwd: string): void {
		if (loadedCwd === cwd) return;
		instructions = collectInstructions(cwd);
		loadedCwd = cwd;
		// Other extensions can react to the instructions that came into effect.
		pi.events.emit("samantha:instructions_loaded", {
			files: [...instructions.files.map((file) => file.path), ...instructions.scopedRules.map((rule) => rule.path)],
		});
	}

	pi.registerMessageRenderer(MESSAGE_TYPE, (message, { expanded, outputPad }, theme) => {
		const details = message.details as { path?: string } | undefined;
		const title = details?.path ? `Rules from ${details.path}` : "Rules";
		const content = typeof message.content === "string" ? message.content : "";
		const body = expanded ? content : content.split("\n").slice(0, 3).join("\n");
		const box = new Box(outputPad, 1, (t) => theme.bg("customMessageBg", t));
		box.addChild(new Text(`${theme.fg("dim", title)}\n${body}`, 0, 0));
		return box;
	});

	// The files that always apply join the project context of the system prompt.
	pi.on("before_agent_start", async (event, ctx) => {
		ensureLoaded(ctx.cwd);
		// The instruction files the core loaded can include other files too.
		const allowedRoots = [resolve(ctx.cwd), getAgentDir()];
		event.systemPromptOptions.contextFiles = event.systemPromptOptions.contextFiles.map((file) =>
			expandFile(file, allowedRoots),
		);
		for (const file of instructions.files) {
			event.systemPromptOptions.contextFiles.push({ path: file.path, content: file.content });
		}
	});

	// A rule that names files waits until the agent touches one of them.
	pi.on("tool_call", async (event, ctx) => {
		ensureLoaded(ctx.cwd);
		const paths = touchedPaths(event, ctx.cwd);
		if (paths.length === 0) return;
		for (const rule of instructions.scopedRules) {
			if (sent.has(rule.path)) continue;
			if (!paths.some((path) => ruleApplies(rule, path, ctx.cwd))) continue;
			sent.add(rule.path);
			const shown = relative(ctx.cwd, rule.path) || rule.path;
			pi.sendMessage(
				{
					customType: MESSAGE_TYPE,
					content: `Rules from ${shown}:\n\n${rule.content}`,
					display: true,
					details: { path: shown },
				},
				{ deliverAs: "steer" },
			);
		}
	});
}
