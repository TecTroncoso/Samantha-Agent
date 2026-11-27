/**
 * Permission gate for tool calls.
 *
 * Rules decide whether a call is allowed, denied, or needs the user's approval:
 *
 *   { "tool": "bash", "pattern": "git push*", "behavior": "ask" }
 *   { "tool": "read", "pattern": ".env*", "behavior": "deny" }
 *
 * They are read from `permissions.json` in the project config directory and in the agent
 * directory. Project rules win over agent rules, and the built-in defaults lose against both.
 * The first matching rule decides.
 *
 * Two things sit outside the rules:
 *
 *   - The locked rules, which no other rule can hide, because they cover the operations that
 *     destroy the machine or hand out credentials.
 *   - The directories the agent may work in. A call that reaches outside them asks, even when a
 *     rule allows the tool, because a rule that allows a command does not say where it may run.
 */

import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { loadReferences, type Reference } from "../references/discovery.ts";
import { decidePermission, type PermissionDecision, type Subject } from "./decide.ts";
import { BUILTIN_DEFAULT_BEHAVIOR, BUILTIN_LOCKED_RULES, BUILTIN_RULES } from "./defaults.ts";
import { externalTargetsFor, isInsideRoots } from "./external.ts";
import { patchTargets, patchTextOf } from "./patch-targets.ts";
import {
	DEFAULT_EXTERNAL_BEHAVIOR,
	FALLBACK_BEHAVIOR,
	loadPermissionsFile,
	mergeRuleSets,
	type RuleSet,
} from "./rules.ts";
import { describeShadowedRule, findShadowedRules } from "./shadowed.ts";
import type { PatchOperation, PermissionRule } from "./types.ts";

/** The built-in rule set, used when no configuration file exists. */
function builtinRuleSet(): RuleSet {
	return {
		rules: BUILTIN_RULES,
		lockedRules: BUILTIN_LOCKED_RULES,
		defaultBehavior: BUILTIN_DEFAULT_BEHAVIOR,
		sources: ["built-in defaults"],
	};
}

/**
 * The value a rule pattern is matched against.
 *
 * The tool arguments come straight from the model, before the tool validates them, so every
 * field read here is checked. The tool name does not narrow the input type, because a custom
 * tool can use any name, so the arguments are read as a plain record.
 */
function subjectFor(event: ToolCallEvent, cwd: string): Subject | undefined {
	const input = event.input as Record<string, unknown>;
	switch (event.toolName) {
		case "bash":
		case "powershell":
			return typeof input.command === "string" ? { kind: "command", value: input.command } : undefined;
		case "read":
		case "edit":
		case "write":
		case "grep":
		case "find":
		case "ls": {
			const target = typeof input.path === "string" ? input.path : ".";
			return { kind: "path", value: isAbsolute(target) ? resolve(target) : resolve(cwd, target) };
		}
		default: {
			if (typeof input.command === "string") return { kind: "command", value: input.command };
			if (typeof input.url === "string") return { kind: "text", value: input.url };
			return undefined;
		}
	}
}

/**
 * The tools a patch stands in for.
 *
 * A patch reads the files it matches against, changes them, and can create or remove them, so
 * the rules of `read`, `edit`, and `write` apply to every path it names. A rule that wants to
 * tell the operations apart can use the `operation` field.
 */
const PATCH_TOOLS = ["patch", "edit", "read", "write"];

/** A subject of a tool call and the tools whose rules apply to it. */
interface CallSubject {
	subject: Subject | undefined;
	/** The called tool and the tools it stands in for. */
	toolNames: string[];
}

/** Extract every file operation named by a patch. */
function patchOperations(patchText: string): Array<{ operation: PatchOperation; path: string }> {
	return patchTargets(patchText);
}

/**
 * Extract every file path named by a patch, with the operation it performs on it.
 *
 * A patch that updates a file reads it, and its error hints can carry the file content to the
 * model, so the rules of `read` apply to it.
 */
function patchSubjectsFor(input: Record<string, unknown>, cwd: string): CallSubject[] {
	const patchText = patchTextOf(input);
	if (patchText === undefined) return [];

	const targets = patchOperations(patchText);
	if (targets.length === 0) {
		// The patch names no file, so every rule of every equivalent tool applies.
		return [{ subject: undefined, toolNames: PATCH_TOOLS }];
	}

	const subjects = new Map<string, CallSubject>();
	for (const target of targets) {
		const absolutePath = isAbsolute(target.path) ? resolve(target.path) : resolve(cwd, target.path);
		const key = `${target.operation}:${absolutePath}`;
		if (subjects.has(key)) continue;
		subjects.set(key, {
			subject: { kind: "path", value: absolutePath, operation: target.operation },
			toolNames: PATCH_TOOLS,
		});
	}
	return [...subjects.values()];
}

/** Return every path or command subject that a tool call exposes to permission rules. */
function subjectsFor(event: ToolCallEvent, cwd: string): CallSubject[] {
	const input = event.input as Record<string, unknown>;
	if (event.toolName === "patch") return patchSubjectsFor(input, cwd);
	const subject = subjectFor(event, cwd);
	return subject ? [{ subject, toolNames: [event.toolName] }] : [];
}

/** A short description of the call, shown in the approval prompt. */
function describeCall(toolName: string, subject: Subject | undefined): string {
	if (!subject) return toolName;
	if (subject.kind === "command") return `${toolName}: ${subject.value}`;
	if (subject.kind === "path") return `${toolName}: ${subject.value}`;
	return `${toolName}: ${subject.value}`;
}

/** Describe all subjects exposed by one tool call. */
function describeSubjects(toolName: string, subjects: Subject[]): string {
	if (subjects.length === 0) return toolName;
	if (subjects.length === 1) return describeCall(toolName, subjects[0]);
	return `${toolName}: ${subjects.map((subject) => subject.value).join(", ")}`;
}

/** The reason shown when a rule denies a call. */
function denyReason(decision: PermissionDecision, summary: string): string {
	const origin = decision.rule?.origin ?? "configuration";
	const pattern = decision.rule?.pattern;
	const scope = pattern ? `${decision.rule?.tool} rule "${pattern}"` : `${decision.rule?.tool} rule`;
	return (
		`Permission denied by the ${origin} ${scope}: ${summary}. ` +
		"Do not retry this call. Tell the user what you wanted to do and ask them to run it, or propose an alternative."
	);
}

/** The reason shown when the user rejects a call. */
function rejectedReason(summary: string): string {
	return `The user denied this call: ${summary}. Do not retry it. Ask the user how to proceed.`;
}

/** The reason shown when a call needs approval but there is no interactive UI. */
function noUiReason(summary: string): string {
	return (
		`This call needs approval but there is no interactive UI to ask: ${summary}. ` +
		"Do not retry it. Tell the user what you wanted to run so they can run it themselves."
	);
}

export default function permissionsExtension(pi: ExtensionAPI): void {
	const sessionRules: PermissionRule[] = [];
	const sessionDirectories: string[] = [];
	let ruleSet: RuleSet = builtinRuleSet();
	let ruleErrors: string[] = [];
	let shadowedRules: string[] = [];
	let loadedCwd: string | undefined;
	/** The external references the read-only tools may consult without asking. */
	let references: Reference[] = [];

	function reload(cwd: string): void {
		const sets: RuleSet[] = [];
		const errors: string[] = [];

		const projectFile = join(cwd, CONFIG_DIR_NAME, "permissions.json");
		const agentFile = join(getAgentDir(), "permissions.json");
		if (existsSync(projectFile)) {
			const loaded = loadPermissionsFile(projectFile, "project");
			sets.push(loaded.set);
			errors.push(...loaded.errors);
		}
		if (existsSync(agentFile) && resolve(agentFile) !== resolve(projectFile)) {
			const loaded = loadPermissionsFile(agentFile, "user");
			sets.push(loaded.set);
			errors.push(...loaded.errors);
		}

		sets.push(builtinRuleSet());
		ruleSet = mergeRuleSets(sets);
		ruleErrors = errors;
		shadowedRules = findShadowedRules([...ruleSet.lockedRules, ...ruleSet.rules]).map(describeShadowedRule);
		references = loadReferences(cwd).references;
		loadedCwd = cwd;
	}

	/** Load the rules the first time a call is checked, so a session without a start event still has them. */
	function ensureLoaded(cwd: string): void {
		if (loadedCwd !== cwd) reload(cwd);
	}

	/** The directories the agent may work in: the project, the configured ones, and the granted ones. */
	function allowedRoots(cwd: string): string[] {
		const roots = [cwd];
		for (const directory of ruleSet.directories ?? []) {
			roots.push(isAbsolute(directory) ? resolve(directory) : resolve(cwd, directory));
		}
		roots.push(...sessionDirectories);
		return roots;
	}

	/**
	 * Check whether the call reaches outside the allowed directories.
	 *
	 * The check runs before the rules that allow a call, because a rule that allows a command
	 * says nothing about where the command may run.
	 */
	/** The tools that only read, so they may consult the external references. */
	const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);

	/**
	 * Check whether the call reaches outside the allowed directories.
	 *
	 * The check runs before the rules that allow a call, because a rule that allows a command
	 * says nothing about where the command may run.
	 */
	async function externalDecision(
		event: ToolCallEvent,
		ctx: ExtensionContext,
	): Promise<{ block: true; reason: string } | undefined> {
		const behavior = ruleSet.externalBehavior ?? DEFAULT_EXTERNAL_BEHAVIOR;
		if (behavior === "allow") return undefined;

		const roots = allowedRoots(ctx.cwd);
		const outside = externalTargetsFor(event, ctx.cwd).filter((target) => {
			if (isInsideRoots(target.path, roots)) return false;
			// A reference is a library the agent may consult, not a risk: the read-only tools may
			// enter it without asking, while everything that writes still needs the external check.
			if (
				READ_ONLY_TOOLS.has(event.toolName) &&
				references.some((reference) => isInsideRoots(target.path, [reference.path]))
			) {
				return false;
			}
			return true;
		});
		if (outside.length === 0) return undefined;

		const summary = outside.map((target) => `${target.path} (${target.source})`).join(", ");
		if (behavior === "deny") {
			return {
				block: true,
				reason:
					`Permission denied: the call reaches outside the project: ${summary}. ` +
					"Do not retry this call. Tell the user what you wanted to do and ask them to run it.",
			};
		}
		if (!ctx.hasUI) {
			return { block: true, reason: noUiReason(`the call reaches outside the project: ${summary}`) };
		}

		// The agent needs the user: other extensions can react to it.
		pi.events.emit("samantha:notification", {
			kind: "permission",
			tool: event.toolName,
			message: `Permission required: the call reaches outside the project: ${summary}`,
		});
		const choice = await ctx.ui.select(`Permission required: the call reaches outside the project: ${summary}`, [
			"Allow once",
			"Allow for the rest of this session",
			"Deny",
		]);
		if (choice === "Allow once") return undefined;
		if (choice === "Allow for the rest of this session") {
			for (const target of outside) sessionDirectories.push(target.path);
			return undefined;
		}
		return { block: true, reason: rejectedReason(`the call reaches outside the project: ${summary}`) };
	}

	pi.on("session_start", async (_event, ctx) => {
		reload(ctx.cwd);
		for (const warning of shadowedRules) ctx.ui.notify(warning, "warning");
	});

	pi.on("tool_call", async (event, ctx) => {
		ensureLoaded(ctx.cwd);
		const subjects = subjectsFor(event, ctx.cwd);
		const rules = [...ruleSet.lockedRules, ...sessionRules, ...ruleSet.rules];
		const defaultBehavior = ruleSet.defaultBehavior ?? FALLBACK_BEHAVIOR;
		const decisions =
			subjects.length === 0
				? [decidePermission(rules, [event.toolName], undefined, ctx.cwd, defaultBehavior)]
				: subjects.map((call) => decidePermission(rules, call.toolNames, call.subject, ctx.cwd, defaultBehavior));

		const denied = decisions.find((decision) => decision.behavior === "deny");
		if (denied) {
			const deniedSubjects = denied.subject ? [denied.subject] : subjects.map((call) => call.subject);
			const summary = describeSubjects(
				event.toolName,
				deniedSubjects.filter((s) => s !== undefined),
			);
			return { block: true, reason: denyReason(denied, summary) };
		}

		const external = await externalDecision(event, ctx);
		if (external) return external;

		if (decisions.every((decision) => decision.behavior === "allow")) return;

		const approval = decisions.find((decision) => decision.behavior === "ask");
		const approvalSubjects = decisions.flatMap((decision) =>
			decision.behavior === "ask" && decision.subject ? [decision.subject] : [],
		);
		const summary = describeSubjects(
			event.toolName,
			approvalSubjects.length > 0
				? approvalSubjects
				: subjects.map((call) => call.subject).filter((s) => s !== undefined),
		);
		if (!ctx.hasUI) {
			return { block: true, reason: noUiReason(summary) };
		}

		// A locked rule is answered one call at a time: a grant for the session would not reach
		// it, because the locked rule is decided first.
		const choices =
			approval?.rule?.locked === true
				? ["Allow once", "Deny"]
				: ["Allow once", "Allow for the rest of this session", "Deny"];

		pi.events.emit("samantha:notification", {
			kind: "permission",
			tool: event.toolName,
			message: `Permission required: ${summary}`,
		});
		const choice = await ctx.ui.select(`Permission required: ${summary}`, choices);
		if (choice === "Allow once") return;
		if (choice === "Allow for the rest of this session") {
			if (event.toolName === "patch") {
				for (const decision of decisions.filter((candidate) => candidate.behavior === "ask")) {
					sessionRules.unshift({
						// The rule that asked keeps its tool, so the grant covers the same authority
						// the user approved and nothing more.
						tool: decision.rule?.tool ?? event.toolName,
						pattern: decision.subject?.value ?? decision.rule?.pattern,
						operation: decision.subject?.operation,
						behavior: "allow",
						origin: "session",
					});
				}
			} else {
				sessionRules.unshift({
					tool: event.toolName,
					pattern: approval?.rule?.pattern,
					behavior: "allow",
					origin: "session",
				});
			}
			return;
		}
		return { block: true, reason: rejectedReason(summary) };
	});

	pi.registerCommand("permissions", {
		description: "Show the permission rules and reload them from disk",
		handler: async (_args, ctx) => {
			reload(ctx.cwd);
			const lines = ruleSet.rules.map((rule) => {
				const pattern = rule.pattern ? ` (${rule.pattern})` : "";
				const operation = rule.operation ? ` [${rule.operation}]` : "";
				return `${rule.behavior.padEnd(5)} ${rule.tool}${operation}${pattern} [${rule.origin}]`;
			});
			const lockedLines = ruleSet.lockedRules.map((rule) => {
				const pattern = rule.pattern ? ` (${rule.pattern})` : "";
				const operation = rule.operation ? ` [${rule.operation}]` : "";
				return `${rule.behavior.padEnd(5)} ${rule.tool}${operation}${pattern} [${rule.origin}, locked]`;
			});
			const external = ruleSet.externalBehavior ?? DEFAULT_EXTERNAL_BEHAVIOR;
			const directories = (ruleSet.directories ?? []).join(", ") || "none";
			const header = `Permissions: ${ruleSet.rules.length} rules, ${ruleSet.lockedRules.length} locked, default ${ruleSet.defaultBehavior ?? FALLBACK_BEHAVIOR}`;
			const location = `Outside the project: ${external}. Extra directories: ${directories}`;
			ctx.ui.notify([header, location, ...lockedLines, ...lines].join("\n"), "info");
			for (const warning of shadowedRules) ctx.ui.notify(warning, "warning");
			for (const error of ruleErrors) {
				ctx.ui.notify(error, "error");
			}
		},
	});
}
