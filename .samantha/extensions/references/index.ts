/**
 * External references.
 *
 * The agent learns which libraries, docs, or checkouts it may consult outside the project, and the
 * permission gate lets the read-only tools into them without asking. A reference is not a license
 * to write there: the external-directory check still applies to everything that is not read-only.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadReferences, type ReferenceSet } from "./discovery.ts";

export default function referencesExtension(pi: ExtensionAPI): void {
	let set: ReferenceSet = { references: [], errors: [] };
	let loadedCwd: string | undefined;

	function ensureLoaded(cwd: string): void {
		if (loadedCwd === cwd) return;
		set = loadReferences(cwd);
		loadedCwd = cwd;
	}

	pi.on("before_agent_start", async (event, ctx) => {
		ensureLoaded(ctx.cwd);
		if (set.references.length === 0) return;
		event.systemPromptOptions.sections.references = [
			"External references you may consult with the read-only tools (read, grep, find, ls):",
			...set.references.map((reference) => {
				const description = reference.description ? ` — ${reference.description}` : "";
				return `- ${reference.name}: ${reference.path}${description}`;
			}),
			"These directories are outside the project. Read and search them freely, but do not write there.",
		].join("\n");
	});

	pi.registerCommand("references", {
		description: "Show the external references and reload them from disk",
		handler: async (_args, ctx) => {
			loadedCwd = undefined;
			ensureLoaded(ctx.cwd);
			if (set.references.length === 0) {
				ctx.ui.notify("No external references. Add them to references.json in the agent directory.", "info");
				return;
			}
			const lines = set.references.map((reference) => {
				const description = reference.description ? ` — ${reference.description}` : "";
				return `${reference.name}: ${reference.path}${description}`;
			});
			ctx.ui.notify([`References: ${set.references.length}`, ...lines].join("\n"), "info");
			for (const error of set.errors) ctx.ui.notify(error, "warning");
		},
	});
}
