/**
 * Output styles.
 *
 * A style tells the agent how to answer, without changing what it may do: "explain every change",
 * "answer in one line", "teach me while you work". The style lives in a markdown file in
 * `styles/` of the agent directory or of the project, and the `/style` command selects it.
 *
 * The selected style is kept in `output-style.json` in the agent directory, so the next session
 * starts with it.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { discoverStyles, type OutputStyle } from "./discovery.ts";

/** The section of the system prompt the style becomes. */
const SECTION_NAME = "output_style";

/** The file the selected style is kept in. */
function selectionPath(): string {
	return join(getAgentDir(), "output-style.json");
}

/** The name of the selected style, or undefined when none is selected. */
function loadSelection(): string | undefined {
	const path = selectionPath();
	if (!existsSync(path)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(path, "utf-8")) as { style?: unknown };
		return typeof parsed.style === "string" && parsed.style.trim() !== "" ? parsed.style : undefined;
	} catch {
		return undefined;
	}
}

/** Keep the selected style for the next session. */
function saveSelection(name: string | undefined): void {
	writeFileSync(selectionPath(), `${JSON.stringify({ style: name ?? null }, null, 2)}\n`, "utf-8");
}

export default function stylesExtension(pi: ExtensionAPI): void {
	let selectedName = loadSelection();
	let selected: OutputStyle | undefined;

	/** Find the selected style among the ones that exist now. */
	function refreshSelection(cwd: string): void {
		const styles = discoverStyles(cwd);
		selected = selectedName ? styles.find((style) => style.name === selectedName) : undefined;
	}

	pi.on("before_agent_start", async (event, ctx) => {
		refreshSelection(ctx.cwd);
		if (!selected) return;
		event.systemPromptOptions.sections[SECTION_NAME] = selected.content;
	});

	pi.registerCommand("style", {
		description: "Show the output styles, or select one with /style <name>",
		handler: async (args, ctx) => {
			const styles = discoverStyles(ctx.cwd);
			const name = args.trim();

			if (!name) {
				if (styles.length === 0) {
					ctx.ui.notify(
						`No styles found. Put markdown files in ${join(getAgentDir(), "styles")} or in .samantha/styles of the project.`,
						"info",
					);
					return;
				}
				const lines = styles.map((style) => {
					const mark = style.name === selectedName ? "*" : " ";
					return `${mark} ${style.name} [${style.origin}]: ${style.description}`;
				});
				ctx.ui.notify(
					[
						`Output style: ${selectedName ?? "none"}`,
						...lines,
						"Use /style <name> to select one, or /style none to clear it.",
					].join("\n"),
					"info",
				);
				return;
			}

			if (name === "none") {
				selectedName = undefined;
				selected = undefined;
				saveSelection(undefined);
				ctx.ui.notify("Output style cleared.", "info");
				return;
			}

			const style = styles.find((candidate) => candidate.name === name);
			if (!style) {
				const available = styles.map((candidate) => candidate.name).join(", ") || "none";
				ctx.ui.notify(`Unknown style "${name}". Available styles: ${available}.`, "error");
				return;
			}

			selectedName = style.name;
			selected = style;
			saveSelection(style.name);
			ctx.ui.notify(`Output style set to ${style.name}. It applies from the next run.`, "info");
		},
	});
}
