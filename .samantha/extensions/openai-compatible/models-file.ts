/**
 * The models.json file of the agent directory.
 *
 * A compatible provider is persisted there, so it survives restarts and shows up in `/model`
 * without registering it again. The file is merged, never replaced: the providers that were
 * already configured stay as they are.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** The models.json document. */
export interface ModelsFile {
	$schema?: string;
	providers: Record<string, ProviderEntry>;
	[key: string]: unknown;
}

/** A provider entry in models.json. */
export interface ProviderEntry {
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	models?: Array<Record<string, unknown>>;
	[key: string]: unknown;
}

/** The path of the models.json file of the agent directory. */
export function modelsFilePath(): string {
	return join(getAgentDir(), "models.json");
}

/** Read models.json, or start an empty document when it does not exist. */
export function readModelsFile(): ModelsFile {
	const path = modelsFilePath();
	if (!existsSync(path)) return { providers: {} };
	try {
		const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<ModelsFile>;
		return {
			...parsed,
			providers: typeof parsed.providers === "object" && parsed.providers !== null ? parsed.providers : {},
		};
	} catch {
		return { providers: {} };
	}
}

/** Write models.json back to disk. */
export function writeModelsFile(file: ModelsFile): void {
	const path = modelsFilePath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, "utf-8");
}

/** Add or replace one provider in models.json and write it back. */
export function saveProvider(name: string, entry: ProviderEntry): void {
	const file = readModelsFile();
	file.providers[name] = entry;
	writeModelsFile(file);
}

/** Append models to the enabledModels list in settings.json when that list exists. */
export function enableModelInSettings(providerModels: string | readonly string[]): void {
	const path = join(getAgentDir(), "settings.json");
	if (!existsSync(path)) return;
	let settings: Record<string, unknown> = {};
	try {
		settings = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
	} catch {
		return;
	}
	const enabled = settings.enabledModels;
	if (!Array.isArray(enabled)) return;
	const additions = typeof providerModels === "string" ? [providerModels] : providerModels;
	const missing = additions.filter((providerModel) => !enabled.includes(providerModel));
	if (missing.length === 0) return;
	settings.enabledModels = [...enabled, ...missing];
	writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, "utf-8");
}
