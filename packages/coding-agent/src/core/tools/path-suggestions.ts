/**
 * Suggestions for paths that do not exist.
 *
 * A tool call with a wrong path fails twice: the model retries with the same wrong path. These
 * helpers turn the failure into a hint: the nearest folder that exists, and the names in it that
 * look like what the model asked for.
 */

import { basename, dirname, join } from "node:path";
import { editDistance } from "../../utils/edit-distance.ts";

/** The filesystem calls the suggestions need. */
export interface PathSuggestionOperations {
	/** Whether the path exists. */
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	/** The names in a folder. Absent when the folder cannot be listed. */
	readdir?: (absolutePath: string) => Promise<string[]> | string[];
}

/** Whether the error says the file is not there. */
export function isMissingFileError(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The name without its extension. */
function stem(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * The names in `names` that look like `requested`, best first.
 *
 * The order is the same name in another case, the same name with another extension, one name
 * inside the other, and finally a name one or two characters away from the requested one.
 */
export function suggestSimilarNames(names: readonly string[], requested: string, limit = 3): string[] {
	const name = requested.toLowerCase();
	const wanted = stem(name);
	// A short name leaves no room for a typo, a long one can afford a couple.
	const typos = wanted.length < 3 ? 0 : wanted.length < 5 ? 1 : 2;

	const tier = (candidate: string): number | undefined => {
		if (candidate === name) return 1;
		const found = stem(candidate);
		if (found === wanted) return 2;
		if (
			Math.min(found.length, wanted.length) >= 3 &&
			(candidate.includes(name) || name.includes(candidate) || found.includes(wanted) || wanted.includes(found))
		) {
			return 3;
		}
		if (typos > 0 && Math.abs(found.length - wanted.length) <= typos && editDistance(found, wanted) <= typos) {
			return 4;
		}
		return undefined;
	};

	return names
		.filter((entry) => entry !== requested)
		.flatMap((entry) => {
			const candidate = entry.toLowerCase();
			const rank = tier(candidate);
			return rank === undefined ? [] : [{ entry, rank, distance: editDistance(candidate, name) }];
		})
		.sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.entry.localeCompare(b.entry))
		.slice(0, limit)
		.map((match) => match.entry);
}

/** The names in `folder` that look like `requested`. */
async function similarNamesIn(folder: string, requested: string, ops: PathSuggestionOperations): Promise<string[]> {
	if (!ops.readdir) return [];
	let entries: string[];
	try {
		entries = await ops.readdir(folder);
	} catch {
		return [];
	}
	return suggestSimilarNames(entries, requested);
}

/** The "Did you mean" part of a message, when there is something to suggest. */
function didYouMean(suggestions: string[]): string | undefined {
	if (suggestions.length === 0) return undefined;
	return `Did you mean one of these?\n${suggestions.join("\n")}`;
}

/**
 * The message for a path that does not exist.
 *
 * It names the nearest folder that does exist and the names in it that look like what was asked
 * for, so the model can correct the call instead of repeating it.
 */
export async function missingPathMessage(absolutePath: string, ops: PathSuggestionOperations): Promise<string> {
	const parent = dirname(absolutePath);
	if (await ops.exists(parent)) {
		const suggestions = await similarNamesIn(parent, basename(absolutePath), ops);
		return [`Path not found: ${absolutePath}`, didYouMean(suggestions)].filter(Boolean).join("\n\n");
	}

	// The folder itself is missing: name the first one that exists above it.
	let child = parent;
	let ancestor = dirname(parent);
	while (ancestor !== child) {
		if (await ops.exists(ancestor)) {
			const names = await similarNamesIn(ancestor, basename(child), ops);
			const suggestions = didYouMean(names.map((name) => join(ancestor, name)));
			return [
				`Path not found: ${absolutePath}`,
				`The folder ${child} does not exist. The nearest folder that does is ${ancestor}.`,
				suggestions,
			]
				.filter(Boolean)
				.join("\n\n");
		}
		child = ancestor;
		ancestor = dirname(ancestor);
	}

	return `Path not found: ${absolutePath}`;
}
