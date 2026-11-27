/**
 * The rules that can never apply because an earlier rule already decided.
 *
 * A broad rule placed above a specific one makes the specific one dead: the model asks for
 * something that never gets asked. The gate reports those pairs instead of leaving the user
 * with a rule that looks active and is not.
 */

import type { PermissionRule } from "./types.ts";

/** A rule that never applies, and the rule that decides before it. */
export interface ShadowedRule {
	/** The rule that can never be reached. */
	rule: PermissionRule;
	/** The rule that matches first. */
	shadowedBy: PermissionRule;
}

/** The literal prefix of a pattern that ends with a star. */
function prefixOf(pattern: string): string | undefined {
	if (!pattern.endsWith("*")) return undefined;
	return pattern.slice(0, -1);
}

/** Whether the pattern of the first rule covers the pattern of the second one. */
function patternCovers(covering: string | undefined, covered: string | undefined): boolean {
	if (covering === undefined) return true;
	if (covered === undefined) return false;
	if (covering === "*") return true;
	if (covering === covered) return true;
	const prefix = prefixOf(covering);
	if (prefix === undefined) return false;
	return covered.startsWith(prefix);
}

/** Whether the first rule covers the tool of the second one. */
function toolCovers(covering: PermissionRule, covered: PermissionRule): boolean {
	if (covering.tool === "*" || covering.tool === covered.tool) return true;
	return covering.tool === "bash" && covered.tool === "background_task";
}

/** Find the rules that an earlier rule already decides. */
export function findShadowedRules(rules: PermissionRule[]): ShadowedRule[] {
	const shadowed: ShadowedRule[] = [];
	for (let index = 0; index < rules.length; index++) {
		const rule = rules[index];
		for (let earlier = 0; earlier < index; earlier++) {
			const covering = rules[earlier];
			if (covering.behavior === rule.behavior) continue;
			if (!toolCovers(covering, rule)) continue;
			if (!patternCovers(covering.pattern, rule.pattern)) continue;
			shadowed.push({ rule, shadowedBy: covering });
			break;
		}
	}
	return shadowed;
}

/** The line that describes a shadowed rule. */
export function describeShadowedRule(shadowed: ShadowedRule): string {
	const describe = (rule: PermissionRule): string => {
		const pattern = rule.pattern ? ` "${rule.pattern}"` : "";
		const operation = rule.operation ? ` [${rule.operation}]` : "";
		return `${rule.tool}${operation}${pattern} (${rule.behavior}, ${rule.origin})`;
	};
	return `The rule ${describe(shadowed.rule)} never applies: ${describe(shadowed.shadowedBy)} matches first.`;
}
