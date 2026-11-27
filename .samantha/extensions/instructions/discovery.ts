/**
 * The instruction files that the core does not load.
 *
 * The core loads the instruction file of the working directory and of its ancestors: AGENTS.md
 * or CLAUDE.md. Claude Code loads more: the personal file of a directory (CLAUDE.local.md), the
 * rules of a directory (`.claude/rules/*.md`), each rule scoped to the files it names with a
 * `paths` frontmatter, and the files an instruction file includes with an `@path` reference.
 *
 * This module finds those files and reads them. The extension that uses it decides what to do
 * with them.
 */

import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { globToRegExp } from "../permissions/matchers.ts";

/** The personal instruction file of a directory. */
const PERSONAL_CANDIDATES = ["AGENTS.local.md", "CLAUDE.local.md"];

/** The directories that hold the rules of a directory, relative to it. */
const RULE_DIRECTORIES = [join(".claude", "rules"), join(CONFIG_DIR_NAME, "rules")];

/** The directory that holds the rules of the agent directory. */
const GLOBAL_RULE_DIRECTORY = "rules";

/** How deep a rules directory may nest. */
const MAX_RULE_DEPTH = 3;

/** How deep an included file may include another one. */
const MAX_INCLUDE_DEPTH = 3;

/** The file types an instruction file may include. */
const INCLUDE_EXTENSIONS = new Set([
	".md",
	".markdown",
	".txt",
	".text",
	".json",
	".yaml",
	".yml",
	".toml",
	".xml",
	".csv",
	".html",
	".htm",
	".css",
	".scss",
	".sass",
	".less",
	".js",
	".ts",
	".tsx",
	".jsx",
	".mjs",
	".cjs",
	".py",
	".rb",
	".go",
	".rs",
	".java",
	".sh",
	".ps1",
]);

/** An instruction file that always applies. */
export interface InstructionFile {
	/** Where the file is. */
	path: string;
	/** What the file says, with its includes expanded. */
	content: string;
}

/** A rule that applies only to the files it names. */
export interface ScopedRule extends InstructionFile {
	/** The path patterns the rule applies to. */
	patterns: string[];
	/** The directory the patterns are relative to. */
	baseDir: string;
}

/** The instructions of a directory tree. */
export interface CollectedInstructions {
	/** The files that always apply, in the order the model reads them. */
	files: InstructionFile[];
	/** The rules that wait for a file they name. */
	scopedRules: ScopedRule[];
}

/** Read a file as text, without the byte order mark the core strips too. */
function readText(path: string): string | undefined {
	try {
		const content = readFileSync(path, "utf-8");
		return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
	} catch {
		return undefined;
	}
}

/** Whether a path is inside a directory. */
function isInside(path: string, root: string): boolean {
	const relativePath = relative(root, path);
	return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

/** An `@path` reference in the text of an instruction file. */
const INCLUDE_PATTERN = /(^|[\s(])@([^\s()]+)/g;

/**
 * Expand the `@path` references of an instruction file.
 *
 * A reference names a text file of the project, relative to the file that holds it. A reference
 * that points outside the project, to a file that does not exist, or to a file that is not text
 * stays as it is: an instruction file must not pull the secrets of the machine into the prompt.
 */
function expandIncludes(
	content: string,
	baseDir: string,
	allowedRoots: string[],
	seen: Set<string>,
	depth: number,
): string {
	if (depth > MAX_INCLUDE_DEPTH) return content;
	let inFence = false;
	return content
		.split("\n")
		.map((line) => {
			const trimmed = line.trimStart();
			if (trimmed.startsWith("```")) {
				inFence = !inFence;
				return line;
			}
			if (inFence) return line;
			return line.replace(INCLUDE_PATTERN, (match, prefix: string, reference: string) => {
				const trailing = reference.match(/[.,;:!?]+$/)?.[0] ?? "";
				const name = trailing ? reference.slice(0, -trailing.length) : reference;
				const included = readInclude(name, baseDir, allowedRoots, seen, depth);
				return included === undefined ? match : `${prefix}${included}${trailing}`;
			});
		})
		.join("\n");
}

/** Read the file an `@path` reference names, when it is a text file of the project. */
function readInclude(
	reference: string,
	baseDir: string,
	allowedRoots: string[],
	seen: Set<string>,
	depth: number,
): string | undefined {
	if (reference.startsWith("~") || isAbsolute(reference)) return undefined;
	const target = resolve(baseDir, reference);
	if (!allowedRoots.some((root) => isInside(target, root))) return undefined;
	if (!INCLUDE_EXTENSIONS.has(extname(target).toLowerCase())) return undefined;
	if (seen.has(target)) return undefined;
	seen.add(target);
	const content = readText(target);
	if (content === undefined) return undefined;
	return expandIncludes(content, dirname(target), allowedRoots, seen, depth + 1);
}

/**
 * Expand the includes of an instruction file the core loaded.
 *
 * The core loads AGENTS.md and CLAUDE.md, and those files can include other files too.
 */
export function expandFile(
	file: { path: string; content: string },
	allowedRoots: string[],
): { path: string; content: string } {
	return {
		path: file.path,
		content: expandIncludes(file.content, dirname(file.path), allowedRoots, new Set([file.path]), 0),
	};
}

/**
 * The frontmatter of a rule file.
 *
 * A type alias rather than an interface: `parseFrontmatter` constrains its parameter to
 * `Record<string, unknown>`, and only an alias picks up the implicit index signature.
 */
type RuleFrontmatter = {
	paths?: unknown;
};

/** The path patterns of a `paths` frontmatter. */
function parsePatterns(value: unknown): string[] {
	const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	return raw
		.filter((entry): entry is string => typeof entry === "string")
		.map((entry) => entry.trim().replace(/\\/g, "/"))
		.filter((entry) => entry.length > 0);
}

/**
 * Read a rule file.
 *
 * A rule without `paths` always applies. A rule with `paths` applies to the files it names.
 */
function readRule(path: string, allowedRoots: string[]): { file?: InstructionFile; rule?: ScopedRule } {
	const raw = readText(path);
	if (raw === undefined) return {};
	let frontmatter: RuleFrontmatter;
	let body: string;
	try {
		const parsed = parseFrontmatter<RuleFrontmatter>(raw);
		frontmatter = parsed.frontmatter;
		body = parsed.body;
	} catch {
		return {};
	}
	const patterns = parsePatterns(frontmatter.paths);
	const content = expandIncludes(body, dirname(path), allowedRoots, new Set([path]), 0);
	if (patterns.length === 0) return { file: { path, content } };
	return { rule: { path, content, patterns, baseDir: dirname(path) } };
}

/** The rule files of a directory, sorted by name. */
function listRuleFiles(directory: string, depth = 0): string[] {
	if (depth > MAX_RULE_DEPTH) return [];
	let entries: Dirent[];
	try {
		entries = readdirSync(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	const files: string[] = [];
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...listRuleFiles(path, depth + 1));
			continue;
		}
		if (entry.name.endsWith(".md")) files.push(path);
	}
	return files;
}

/**
 * The instruction files of a working directory and its ancestors.
 *
 * The order follows the core: the instructions of the agent directory first, then the
 * directories from the root of the filesystem down to the working directory, so the file closest
 * to the work has the last word.
 */
export function collectInstructions(cwd: string): CollectedInstructions {
	const projectRoot = resolve(cwd);
	const agentDir = getAgentDir();
	// An instruction file may include the files of the project and the files of the agent
	// directory, which holds the instructions of the user.
	const allowedRoots = [projectRoot, agentDir];
	const files: InstructionFile[] = [];
	const scopedRules: ScopedRule[] = [];
	const seen = new Set<string>();

	const addFile = (file: InstructionFile): void => {
		if (seen.has(file.path)) return;
		seen.add(file.path);
		files.push(file);
	};
	const addRule = (rule: ScopedRule): void => {
		if (seen.has(rule.path)) return;
		seen.add(rule.path);
		scopedRules.push(rule);
	};

	const addDirectory = (directory: string): void => {
		for (const name of PERSONAL_CANDIDATES) {
			const path = join(directory, name);
			const content = readText(path);
			if (content === undefined) continue;
			addFile({ path, content: expandIncludes(content, directory, allowedRoots, new Set([path]), 0) });
			break;
		}
		for (const ruleDirectory of RULE_DIRECTORIES) {
			for (const path of listRuleFiles(join(directory, ruleDirectory))) {
				const { file, rule } = readRule(path, allowedRoots);
				if (file) addFile(file);
				if (rule) addRule(rule);
			}
		}
	};

	// The instructions of the agent directory, which apply to every project.
	for (const name of PERSONAL_CANDIDATES) {
		const path = join(agentDir, name);
		const content = readText(path);
		if (content === undefined) continue;
		addFile({ path, content: expandIncludes(content, agentDir, allowedRoots, new Set([path]), 0) });
		break;
	}
	for (const path of listRuleFiles(join(agentDir, GLOBAL_RULE_DIRECTORY))) {
		const { file, rule } = readRule(path, allowedRoots);
		if (file) addFile(file);
		if (rule) addRule(rule);
	}

	// The directories from the root of the filesystem down to the working directory.
	const directories: string[] = [];
	let current = projectRoot;
	while (true) {
		directories.push(current);
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	directories.reverse();
	for (const directory of directories) addDirectory(directory);

	return { files, scopedRules };
}

/** Whether a path pattern covers a path relative to a directory. */
function patternCovers(pattern: string, relativePath: string): boolean {
	const normalized = pattern.replace(/\\/g, "/").trim();
	const regex = globToRegExp(normalized, "path");
	if (!normalized.includes("/")) return regex.test(basename(relativePath));
	if (regex.test(relativePath)) return true;
	// "dir/**" also covers the directory itself, so a search inside it counts.
	if (normalized.endsWith("/**")) return relativePath === normalized.slice(0, -3);
	return false;
}

/** Whether a rule applies to a file. */
export function ruleApplies(rule: ScopedRule, path: string, cwd: string): boolean {
	const fromProject = relative(resolve(cwd), path).replace(/\\/g, "/");
	const fromRule = relative(rule.baseDir, path).replace(/\\/g, "/");
	return rule.patterns.some((pattern) => patternCovers(pattern, fromProject) || patternCovers(pattern, fromRule));
}
