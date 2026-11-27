/**
 * Deciding what a tool call is allowed to do from the configured rules.
 */

import { commandMatches, matchPathPattern, matchTextPattern } from "./matchers.ts";
import type { PatchOperation, PermissionBehavior, PermissionRule, SubjectKind } from "./types.ts";

/** The value a rule pattern is matched against. */
export interface Subject {
	kind: SubjectKind;
	value: string;
	/** The patch file operation this subject belongs to, when the call is a patch. */
	operation?: PatchOperation;
}

/** The outcome of matching the rules against a tool call. */
export interface PermissionDecision {
	behavior: PermissionBehavior;
	/** The rule that decided, when one matched. */
	rule?: PermissionRule;
	/** What the rule was matched against. */
	subject?: Subject;
}

/**
 * Tools whose authority is shared with another tool.
 *
 * Without these aliases, a rule could be bypassed by using an equivalent built-in tool.
 */
const TOOL_ALIASES: Record<string, string[]> = {
	background_task: ["bash"],
};

/** Whether a rule's tool name covers the tools being called. */
function toolMatches(rule: PermissionRule, toolNames: string[]): boolean {
	const ruleTool = rule.tool.toLowerCase();
	if (ruleTool === "*") return true;
	return toolNames.some((toolName) => {
		const name = toolName.toLowerCase();
		if (name === ruleTool) return true;
		return (TOOL_ALIASES[name] ?? []).includes(ruleTool);
	});
}

/** Whether a rule's patch operation covers the operation being called. */
function operationMatches(rule: PermissionRule, subject: Subject | undefined): boolean {
	if (rule.operation === undefined) return true;
	return subject?.operation === rule.operation;
}

/** Whether a rule's pattern covers the call. */
function patternMatches(rule: PermissionRule, subject: Subject | undefined, cwd: string): boolean {
	if (rule.pattern === undefined) return true;
	if (!subject) return false;
	switch (subject.kind) {
		case "command":
			return commandMatches(rule.pattern, subject.value);
		case "path":
			return matchPathPattern(rule.pattern, subject.value, cwd);
		case "text":
			return matchTextPattern(rule.pattern, subject.value);
	}
}

/**
 * Find the rule that covers a tool call.
 *
 * `toolNames` holds the called tool and the tools it stands in for: a patch that updates a file
 * is also a read and an edit, so the rules of those tools apply to it.
 *
 * The rules are read in order, so the first one that matches decides. A rule that denies is the
 * exception: a denial is never softened by an earlier rule that allows or asks.
 */
export function decidePermission(
	rules: PermissionRule[],
	toolNames: string[],
	subject: Subject | undefined,
	cwd: string,
	defaultBehavior: PermissionBehavior,
): PermissionDecision {
	let first: PermissionDecision | undefined;
	for (const rule of rules) {
		if (!toolMatches(rule, toolNames)) continue;
		if (!operationMatches(rule, subject)) continue;
		if (!patternMatches(rule, subject, cwd)) continue;
		const decision: PermissionDecision = { behavior: rule.behavior, rule, subject };
		if (rule.behavior === "deny") return decision;
		first ??= decision;
	}
	return first ?? { behavior: defaultBehavior };
}
