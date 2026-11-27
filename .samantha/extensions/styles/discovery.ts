/**
 * The output styles of a session.
 *
 * A style is a markdown file with a name and a description in its frontmatter. The body of the
 * file tells the agent how to answer, and it becomes a section of the system prompt while the
 * style is selected.
 *
 * The files live in `styles/` of the agent directory and in `.samantha/styles/` of the project.
 * A style of the project wins over a style of the agent directory with the same name.
 */

import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

/** One output style. */
export interface OutputStyle {
	name: string;
	description: string;
	/** What the style tells the agent to do. */
	content: string;
	/** Where the file is. */
	path: string;
	origin: "project" | "user";
}

/** The frontmatter of a style file. */
type StyleFrontmatter = {
	name?: unknown;
	description?: unknown;
};

/** The styles of one directory. */
function loadStyles(directory: string, origin: "project" | "user"): OutputStyle[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(directory, { withFileTypes: true });
	} catch {
		return [];
	}

	const styles: OutputStyle[] = [];
	for (const entry of entries) {
		if (!entry.name.endsWith(".md")) continue;
		if (!entry.isFile()) continue;
		const path = join(directory, entry.name);
		let frontmatter: StyleFrontmatter;
		let body: string;
		try {
			const parsed = parseFrontmatter<StyleFrontmatter>(readFileSync(path, "utf-8"));
			frontmatter = parsed.frontmatter;
			body = parsed.body;
		} catch {
			continue;
		}
		if (typeof frontmatter.name !== "string" || frontmatter.name.trim() === "") continue;
		styles.push({
			name: frontmatter.name.trim(),
			description: typeof frontmatter.description === "string" ? frontmatter.description : "",
			content: body,
			path,
			origin,
		});
	}
	return styles;
}

/** The styles of the agent directory and of the project. */
export function discoverStyles(cwd: string): OutputStyle[] {
	const styles = new Map<string, OutputStyle>();
	for (const style of loadStyles(join(getAgentDir(), "styles"), "user")) {
		styles.set(style.name, style);
	}
	for (const style of loadStyles(join(cwd, CONFIG_DIR_NAME, "styles"), "project")) {
		styles.set(style.name, style);
	}
	return [...styles.values()].sort((a, b) => a.name.localeCompare(b.name));
}
