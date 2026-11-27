/**
 * Pattern matching for permission rules: shell commands, file paths, and plain text.
 */

import * as path from "node:path";
import type { SubjectKind } from "./types.ts";

/** Split a shell command into the parts a rule can match, ignoring separators inside quotes. */
export function splitCommandSegments(command: string): string[] {
	const segments: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;

	for (let index = 0; index < command.length; index++) {
		const char = command[index];
		if (quote) {
			current += char;
			if (char === quote) quote = null;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			current += char;
			continue;
		}
		const pair = command.slice(index, index + 2);
		if (pair === "&&" || pair === "||") {
			segments.push(current);
			current = "";
			index += 1;
			continue;
		}
		if (char === ";" || char === "|" || char === "&" || char === "\n") {
			segments.push(current);
			current = "";
			continue;
		}
		current += char;
	}

	segments.push(current);
	return segments.map((segment) => segment.trim()).filter((segment) => segment.length > 0);
}

/** Escape a string so it can be used literally inside a regular expression. */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Build a regular expression from a glob pattern. */
export function globToRegExp(pattern: string, kind: SubjectKind): RegExp {
	let source = "";
	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index];
		if (char === "*") {
			const isPathDoubleStar = kind === "path" && pattern[index + 1] === "*";
			if (isPathDoubleStar) {
				if (pattern[index + 2] === "/") {
					// "**/" also matches zero directories, so "**/.env" matches ".env".
					source += "(?:.*/)?";
					index += 2;
				} else {
					source += ".*";
					index += 1;
				}
				continue;
			}
			source += kind === "path" ? "[^/]*" : ".*";
			continue;
		}
		if (char === "?") {
			source += kind === "path" ? "[^/]" : ".";
			continue;
		}
		source += escapeRegExp(char);
	}
	return new RegExp(`^${source}$`);
}

/** Match one shell command against a rule pattern. */
export function matchCommandPattern(pattern: string, command: string): boolean {
	const trimmed = pattern.trim();
	if (trimmed.endsWith(":*")) {
		// Claude Code's legacy prefix syntax: "git push:*" matches "git push origin main".
		const prefix = trimmed.slice(0, -2).trim();
		return command === prefix || command.startsWith(`${prefix} `);
	}
	if (trimmed.includes("*") || trimmed.includes("?")) {
		return globToRegExp(trimmed, "command").test(command);
	}
	return command === trimmed;
}

/**
 * Match a shell command against a rule pattern.
 *
 * The whole command and every segment of it are checked, so "ls && rm -rf /" cannot slip past a
 * rule that only covers "rm -rf".
 */
export function commandMatches(pattern: string, command: string): boolean {
	if (matchCommandPattern(pattern, command)) return true;
	return splitCommandSegments(command).some((segment) => matchCommandPattern(pattern, segment));
}

/** Match a file path against a rule pattern. */
export function matchPathPattern(pattern: string, absolutePath: string, cwd: string): boolean {
	const normalizedPattern = pattern.replace(/\\/g, "/");
	const normalizedAbsolute = absolutePath.replace(/\\/g, "/");
	const relative = path.relative(cwd, absolutePath).replace(/\\/g, "/");
	const candidates = [normalizedAbsolute];
	if (relative && !relative.startsWith("..")) candidates.push(relative);

	const regex = globToRegExp(normalizedPattern, "path");
	if (!normalizedPattern.includes("/")) {
		// A pattern without a separator matches the file name at any depth.
		return candidates.some((candidate) => regex.test(path.basename(candidate)));
	}
	return candidates.some((candidate) => regex.test(candidate));
}

/** Match a plain text value, such as a URL, against a rule pattern. */
export function matchTextPattern(pattern: string, text: string): boolean {
	if (pattern === text) return true;
	return globToRegExp(pattern, "text").test(text);
}
