/**
 * Built-in permission rules: the defaults every Samantha session starts with.
 */

import type { PermissionRule } from "./types.ts";

/** Behavior for calls that no rule matches. */
export const BUILTIN_DEFAULT_BEHAVIOR = "allow";

/**
 * Defaults that ask before the irreversible or outward-facing operations.
 *
 * These are deliberately few: a rule that asks for everything trains the user to click through
 * the prompt. Project and user rules can override any of them.
 */
/** The built-in rules, before they get their origin. */
const RAW_RULES: Array<Omit<PermissionRule, "origin">> = [
	// Destructive file operations.
	{ tool: "bash", pattern: "rm -rf*", behavior: "ask" },
	{ tool: "bash", pattern: "rm -fr*", behavior: "ask" },
	{ tool: "bash", pattern: "rm -r *", behavior: "ask" },
	{ tool: "powershell", pattern: "Remove-Item*", behavior: "ask" },
	{ tool: "powershell", pattern: "rm *", behavior: "ask" },
	{ tool: "powershell", pattern: "rmdir*", behavior: "ask" },
	{ tool: "powershell", pattern: "format *", behavior: "ask" },

	// Files that a patch removes. A patch that deletes a file is a file removal, so it asks
	// like the shell commands that remove files do.
	{ tool: "patch", operation: "delete", behavior: "ask" },

	// Git operations that lose work or publish it.
	{ tool: "bash", pattern: "git push*", behavior: "ask" },
	{ tool: "bash", pattern: "git reset --hard*", behavior: "ask" },
	{ tool: "bash", pattern: "git clean*", behavior: "ask" },
	{ tool: "bash", pattern: "git checkout --*", behavior: "ask" },
	{ tool: "bash", pattern: "git *worktree remove*", behavior: "ask" },
	{ tool: "bash", pattern: "git *branch -D*", behavior: "ask" },
	{ tool: "bash", pattern: "git *branch *--force*", behavior: "ask" },
	{ tool: "bash", pattern: "git *update-ref -d*", behavior: "ask" },
	{ tool: "powershell", pattern: "git *worktree remove*", behavior: "ask" },
	{ tool: "powershell", pattern: "git *branch -D*", behavior: "ask" },
	{ tool: "powershell", pattern: "git *branch *--force*", behavior: "ask" },
	{ tool: "powershell", pattern: "git *update-ref -d*", behavior: "ask" },

	// System level operations.
	{ tool: "bash", pattern: "sudo *", behavior: "ask" },
	{ tool: "bash", pattern: "dd *", behavior: "ask" },
	{ tool: "bash", pattern: "mkfs*", behavior: "ask" },
	{ tool: "bash", pattern: "shutdown*", behavior: "ask" },
	{ tool: "bash", pattern: "reboot*", behavior: "ask" },
];

/**
 * The rules that no other rule can override.
 *
 * They cover the operations that destroy the machine or hand out credentials, which are the ones
 * a broad "allow" rule would take away. A locked rule is decided before every other rule, so it
 * can only be answered, never hidden.
 */
const RAW_LOCKED_RULES: Array<Omit<PermissionRule, "origin">> = [
	// Removing the root of the system or the home directory.
	{ tool: "bash", pattern: "rm -rf /*", behavior: "ask" },
	{ tool: "bash", pattern: "rm -fr /*", behavior: "ask" },
	{ tool: "bash", pattern: "rm -rf ~*", behavior: "ask" },
	{ tool: "bash", pattern: "rm -rf $HOME*", behavior: "ask" },

	// Files that hold credentials.
	{ tool: "read", pattern: ".env*", behavior: "ask" },
	{ tool: "read", pattern: "*.pem", behavior: "ask" },
	{ tool: "read", pattern: "id_rsa*", behavior: "ask" },
	{ tool: "read", pattern: ".ssh/*", behavior: "ask" },

	// Files that run code when something else reads them.
	{ tool: "read", pattern: ".gitconfig", behavior: "ask" },
	{ tool: "read", pattern: ".gitmodules", behavior: "ask" },
	{ tool: "read", pattern: ".bashrc", behavior: "ask" },
	{ tool: "read", pattern: ".bash_profile", behavior: "ask" },
	{ tool: "read", pattern: ".zshrc", behavior: "ask" },
	{ tool: "read", pattern: ".profile", behavior: "ask" },
	{ tool: "read", pattern: ".mcp.json", behavior: "ask" },

	// The internals of the repository.
	{ tool: "write", pattern: ".git/**", behavior: "ask" },
	{ tool: "edit", pattern: ".git/**", behavior: "ask" },
	{ tool: "patch", pattern: ".git/**", behavior: "ask" },
];

/** The built-in rules, with the origin every rule carries. */
export const BUILTIN_RULES: PermissionRule[] = RAW_RULES.map((rule) => ({ ...rule, origin: "builtin" }));

/** The built-in rules that no other rule can override. */
export const BUILTIN_LOCKED_RULES: PermissionRule[] = RAW_LOCKED_RULES.map((rule) => ({
	...rule,
	origin: "builtin",
	locked: true,
}));
