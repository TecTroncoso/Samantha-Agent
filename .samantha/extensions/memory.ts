/**
 * Persistent project memory.
 *
 * Memory is stored outside the project, in the Samantha agent directory, so it
 * survives sessions without polluting the repository. MEMORY.md is the index
 * injected into the system prompt; each memory is a separate Markdown file with
 * frontmatter. The model reads and writes the files with the normal read, write,
 * and edit tools, so no extra tool is required.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

const MEMORY_INDEX_MAX_LINES = 200;

interface MemoryPaths {
	dir: string;
	index: string;
}

function memoryPaths(cwd: string): MemoryPaths {
	const project = basename(cwd).replace(/[^\w.-]+/g, "-") || "project";
	const hash = createHash("sha1").update(cwd).digest("hex").slice(0, 8);
	const dir = join(getAgentDir(), "memory", `${project}-${hash}`);
	return { dir, index: join(dir, "MEMORY.md") };
}

function ensureIndex(paths: MemoryPaths): void {
	mkdirSync(paths.dir, { recursive: true });
	if (!existsSync(paths.index)) {
		writeFileSync(
			paths.index,
			"# Memory Index\n\nOne line per memory: `- [Title](file.md) — one-line description`.\n",
			"utf-8",
		);
	}
}

function readIndex(paths: MemoryPaths): string {
	try {
		const text = readFileSync(paths.index, "utf-8").trim();
		return text.length > 0 ? text : "(empty)";
	} catch {
		return "(empty)";
	}
}

function memorySection(cwd: string): string {
	const paths = memoryPaths(cwd);
	ensureIndex(paths);
	const index = readIndex(paths);
	return `# Memory

You have persistent memory for this project at \`${paths.dir}\`.
The index is already loaded below. Open a memory file with read only when it is relevant to the current task.

## Types of memory

- user: the user's role, expertise, durable preferences, and working style.
- feedback: corrections and guidance the user gave about how you should work.
- project: goals, deadlines, constraints, and decisions that are not derivable from the code.
- reference: external resources such as URLs, dashboards, issue trackers, and documentation.

## What not to save

Code patterns, architecture, file structure, git history, dependency lists, debugging recipes, and anything already written in AGENTS.md or CLAUDE.md are derivable from the repository. Do not store them. Do not store secrets, tokens, passwords, or credentials.

## When to save

Save when the user states a durable preference, corrects your approach, or gives project context that a future session would need. Do not save transient task details, one-off commands, or facts you can rediscover by reading the repository.

To save a memory:
1. Write a new file in the memory directory with frontmatter:
   \`\`\`
   ---
   name: short-kebab-case-name
   description: one-line description
   type: user | feedback | project | reference
   ---
   The memory itself, with enough context to be useful later.
   \`\`\`
2. Add one line to MEMORY.md: \`- [Title](short-kebab-case-name.md) — one-line description\`.
3. Keep MEMORY.md under ${MEMORY_INDEX_MAX_LINES} lines. If it grows past that, merge or remove stale entries.

## Using memory

Memory may be stale. Before acting on it, verify it against the current project state. If a memory conflicts with the repository, trust the repository and update or delete the memory. Do not mention memory to the user unless it is relevant.

## Memory index

${index}`;
}

export default function memoryExtension(pi: ExtensionAPI): void {
	pi.on("before_agent_start", async (event, ctx) => {
		event.systemPromptOptions.sections.memory = memorySection(ctx.cwd);
	});

	pi.registerCommand("memory", {
		description: "Show the persistent memory index for this project",
		handler: async (_args, ctx) => {
			const paths = memoryPaths(ctx.cwd);
			ensureIndex(paths);
			ctx.ui.notify(`${paths.index}\n\n${readIndex(paths)}`, "info");
		},
	});
}
