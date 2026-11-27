/**
 * Format-on-write: run the project's formatter after the agent changes a file.
 *
 * The formatters are the ones the project already has: prettier, biome, oxfmt,
 * gofmt, rustfmt, ruff, black, shfmt or clang-format. A formatter applies when
 * its command exists on this machine and, for the JavaScript ones, when the
 * project declares it. `.samantha/formatters.json` can replace the list and
 * turn the automatic pass off.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	BUILTIN_FORMATTERS,
	type FormatOutcome,
	type FormatterDefinition,
	formatFile,
	projectSupportsFormatter,
} from "./formatters.ts";

interface FormattersConfig {
	/** Whether files are formatted after the agent changes them. Defaults to true. */
	enabled?: boolean;
	/** The formatters to use. Defaults to the built-in list. */
	formatters?: FormatterDefinition[];
}

function loadConfig(): FormattersConfig {
	const path = join(getAgentDir(), "formatters.json");
	if (!existsSync(path)) return { enabled: true };
	try {
		return JSON.parse(readFileSync(path, "utf-8")) as FormattersConfig;
	} catch {
		return { enabled: true };
	}
}

async function applicableFormatters(cwd: string): Promise<FormatterDefinition[]> {
	const definitions = loadConfig().formatters ?? BUILTIN_FORMATTERS;
	const supported: FormatterDefinition[] = [];
	for (const definition of definitions) {
		if (await projectSupportsFormatter(definition, cwd)) supported.push(definition);
	}
	return supported;
}

/** One line about what the formatter did, or nothing when it changed nothing. */
function describeOutcome(target: string, outcome: FormatOutcome): string | undefined {
	if (outcome.status === "none") return undefined;
	if (outcome.status === "failed") {
		return `Formatting ${target} with ${outcome.formatter} failed: ${outcome.reason}. The file keeps its unformatted content.`;
	}
	if (!outcome.changed) return undefined;
	return `Formatted ${target} with ${outcome.formatter}.`;
}

/** The files a patch names, in the order the patch lists them. */
function patchTargets(patch: string): string[] {
	const targets: string[] = [];
	// The patch tool accepts a header that starts with spaces or a tab, so the targets follow the
	// same rule and do not miss a file whose header is indented.
	const pattern = /^[ \t]*\*\*\* (?:Add|Update|Delete) File:[ \t]*([^\r\n]*?)[ \t]*$/gm;
	for (const match of patch.matchAll(pattern)) {
		const path = match[1].trim();
		if (path) targets.push(path);
	}
	return targets;
}

/** The files the agent changed most recently, newest first. */
export default function formatOnWriteExtension(pi: ExtensionAPI): void {
	const editedPaths: string[] = [];

	pi.on("tool_result", async (event, ctx) => {
		if (event.isError) return;
		if (loadConfig().enabled === false) return;

		// A patch names its files in the text; the other tools name one file in the arguments.
		const targets =
			event.toolName === "patch"
				? typeof event.input.patch === "string"
					? patchTargets(event.input.patch)
					: []
				: event.toolName === "edit" || event.toolName === "write"
					? typeof event.input.path === "string"
						? [event.input.path]
						: []
					: [];
		if (targets.length === 0) return;

		const definitions = await applicableFormatters(ctx.cwd);
		if (definitions.length === 0) return;

		const notes: string[] = [];
		for (const target of targets) {
			const previous = editedPaths.indexOf(target);
			if (previous !== -1) editedPaths.splice(previous, 1);
			editedPaths.unshift(target);

			const absolute = isAbsolute(target) ? target : resolve(ctx.cwd, target);
			const outcome = await formatFile(absolute, ctx.cwd, definitions);
			const note = describeOutcome(target, outcome);
			if (note) notes.push(note);
		}
		editedPaths.length = Math.min(editedPaths.length, 10);
		if (notes.length === 0) return;
		return { content: [...event.content, { type: "text", text: notes.join("\n") }] };
	});

	pi.registerCommand("format", {
		description: "Format files with the project's formatter",
		handler: async (args, ctx) => {
			const requested = args
				.trim()
				.split(/[\s,]+/)
				.filter((value) => value.length > 0);
			const targets = requested.length > 0 ? requested : editedPaths.slice(0, 5);
			if (targets.length === 0) {
				ctx.ui.notify("No files to format. Pass paths, or let the agent edit a file first.", "warning");
				return;
			}

			const definitions = await applicableFormatters(ctx.cwd);
			if (definitions.length === 0) {
				ctx.ui.notify("No formatter is available for this project.", "warning");
				return;
			}

			const notes: string[] = [];
			for (const target of targets) {
				const absolute = isAbsolute(target) ? target : resolve(ctx.cwd, target);
				const outcome = await formatFile(absolute, ctx.cwd, definitions);
				const note = describeOutcome(relative(ctx.cwd, absolute) || target, outcome);
				if (note) notes.push(note);
			}
			ctx.ui.notify(notes.length > 0 ? notes.join("\n") : "Every file was already formatted.", "info");
		},
	});
}
