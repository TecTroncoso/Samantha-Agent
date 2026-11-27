/**
 * Types for the permission rules that decide what a tool call is allowed to do.
 */

/** What happens when a rule matches a tool call. */
export type PermissionBehavior = "allow" | "deny" | "ask";

/** Where a rule came from. The first origin in this list that matches wins. */
export type RuleOrigin = "session" | "project" | "user" | "builtin";

/** The file operation of a patch a rule can be limited to. */
export type PatchOperation = "add" | "update" | "delete" | "move";

/** What happens when a call reaches a directory outside the allowed ones. */
export type ExternalDirectoryBehavior = "allow" | "deny" | "ask";

/** A single rule: a tool, an optional pattern, and the behavior it imposes. */
export interface PermissionRule {
	/** Tool name, case-insensitive, or "*" for every tool. */
	tool: string;
	/** Command, path, or URL pattern. Absent matches every call of the tool. */
	pattern?: string;
	/** Limits the rule to one file operation of a patch. Absent matches every operation. */
	operation?: PatchOperation;
	behavior: PermissionBehavior;
	origin: RuleOrigin;
	/**
	 * A locked rule is decided before every other rule, so no other rule can widen or hide it.
	 * Only another locked rule of a higher precedence can.
	 */
	locked?: boolean;
}

/** The kind of value a rule pattern is matched against. */
export type SubjectKind = "command" | "path" | "text";
