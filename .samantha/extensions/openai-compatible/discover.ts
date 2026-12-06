/**
 * Discover the models of an OpenAI-compatible endpoint.
 *
 * The endpoint answers `GET <baseUrl>/models` with the models it exposes. A failure is reported
 * as such, not as an empty catalog: the user then names the model by hand instead of picking one.
 *
 * OpenAI itself only guarantees `id`, but compatible servers often return extra metadata. When
 * they do, we carry through what Pi needs: `reasoning`, `contextWindow`, `maxTokens`, `input`,
 * `compat`, and `thinkingLevelMap`. Unknown values are left absent so the caller can keep safe
 * defaults; nothing is invented.
 */

import type { OpenAICompletionsCompat, ThinkingLevelMap } from "@earendil-works/pi-ai";

/** One model the endpoint exposes. */
export interface DiscoveredModel {
	id: string;
	name?: string;
	reasoning?: boolean;
	contextWindow?: number;
	maxTokens?: number;
	input?: ("text" | "image")[];
	compat?: OpenAICompletionsCompat;
	thinkingLevelMap?: ThinkingLevelMap;
}

/** The result of a discovery attempt. */
export interface DiscoveryResult {
	models: DiscoveredModel[];
	error?: string;
}

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, keys: string[]): string | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim() !== "") return value.trim();
	}
	return undefined;
}

function readPositiveInt(record: Record<string, unknown>, keys: string[]): number | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
		if (typeof value === "string" && value.trim() !== "") {
			const parsed = Number(value.trim());
			if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
		}
	}
	return undefined;
}

function readBoolean(record: Record<string, unknown>, keys: string[]): boolean | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "boolean") return value;
		if (value === "true") return true;
		if (value === "false") return false;
	}
	return undefined;
}

function readInput(record: Record<string, unknown>): ("text" | "image")[] | undefined {
	const raw = record.input ?? record.input_modalities ?? record.inputModalities ?? record.modalities;
	if (!Array.isArray(raw)) return undefined;
	const modalities = raw.filter((item): item is "text" | "image" => item === "text" || item === "image");
	if (modalities.length === 0) return undefined;
	// Pi models always accept text; images are only added when the endpoint says so.
	return Array.from(new Set(["text", ...modalities]));
}

function readSupportedReasoningLevels(value: unknown): Set<string> | undefined {
	const rawLevels =
		isRecord(value) && Array.isArray(value.supported_reasoning_levels)
			? value.supported_reasoning_levels
			: Array.isArray(value)
				? value
				: undefined;
	if (!Array.isArray(rawLevels)) return undefined;

	const levels = new Set<string>();
	for (const item of rawLevels) {
		const level =
			typeof item === "string" ? item : isRecord(item) ? readString(item, ["effort", "level"]) : undefined;
		if (level !== undefined) levels.add(level.toLowerCase());
	}
	return levels;
}

function readThinkingSupportLevels(value: unknown): Set<string> | undefined {
	if (!isRecord(value)) return undefined;
	const thinking = value.thinking;
	if (!isRecord(thinking) || !Array.isArray(thinking.levels)) return undefined;
	return new Set(
		thinking.levels.filter((item): item is string => typeof item === "string").map((item) => item.toLowerCase()),
	);
}

function readThinkingLevelMap(value: unknown): ThinkingLevelMap | undefined {
	const supported = readSupportedReasoningLevels(value) ?? readThinkingSupportLevels(value);
	const explicit = isRecord(value) ? value : undefined;
	const explicitMap = explicit?.thinkingLevelMap ?? explicit?.thinking_level_map;
	const map: ThinkingLevelMap = {};

	if (isRecord(explicitMap)) {
		const keys = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
		let any = false;
		for (const key of keys) {
			const entry = explicitMap[key];
			if (entry === null) {
				map[key] = null;
				any = true;
			} else if (typeof entry === "string") {
				map[key] = entry;
				any = true;
			}
		}
		if (any) return map;
	}

	if (!supported) return undefined;
	const has = (...names: string[]) => names.some((name) => supported.has(name));
	const disabled = has("none", "off");
	const mapValue = (name: string, providerName = name) => (has(name) ? providerName : null);

	for (const key of THINKING_LEVELS) map[key] = null;
	map.off = disabled ? "none" : null;
	map.minimal = mapValue("minimal");
	map.low = mapValue("low");
	map.medium = mapValue("medium");
	map.high = mapValue("high");
	map.xhigh = mapValue("xhigh");
	if (has("max")) map.max = "max";
	else if (has("ultra")) map.max = "ultra";
	return map;
}

function readCompat(record: Record<string, unknown>): OpenAICompletionsCompat | undefined {
	const raw = isRecord(record.compat) ? record.compat : {};
	const compat: Record<string, unknown> = {};

	const supportedReasoningLevels = readSupportedReasoningLevels(record);
	const supportsReasoningEffort =
		readBoolean(raw, ["supportsReasoningEffort", "supports_reasoning_effort"]) ??
		readBoolean(record, ["supportsReasoningEffort", "supports_reasoning_effort"]) ??
		(supportedReasoningLevels ? supportedReasoningLevels.size > 0 : undefined);
	if (supportsReasoningEffort !== undefined) compat.supportsReasoningEffort = supportsReasoningEffort;
	// Also honor a top-level hint when there is no nested `compat`.
	if (compat.supportsReasoningEffort === undefined) {
		const topLevel = readBoolean(record, [
			"supportsReasoningEffort",
			"supports_reasoning_effort",
			"reasoningEffort",
			"reasoning_effort_supported",
		]);
		if (topLevel !== undefined) compat.supportsReasoningEffort = topLevel;
	}

	if (compat.supportsReasoningEffort === true && compat.thinkingFormat === undefined) compat.thinkingFormat = "openai";

	const maxTokensField = readString(raw, ["maxTokensField", "max_tokens_field"]);
	if (maxTokensField === "max_tokens" || maxTokensField === "max_completion_tokens")
		compat.maxTokensField = maxTokensField;

	const thinkingFormat = readString(raw, ["thinkingFormat", "thinking_format"]);
	if (
		thinkingFormat !== undefined &&
		[
			"openai",
			"openrouter",
			"deepseek",
			"together",
			"baseten",
			"zai",
			"qwen",
			"chat-template",
			"qwen-chat-template",
			"string-thinking",
			"ant-ling",
		].includes(thinkingFormat)
	) {
		compat.thinkingFormat = thinkingFormat;
	}

	const requiresReasoningContentOnAssistantMessages = readBoolean(raw, [
		"requiresReasoningContentOnAssistantMessages",
		"requires_reasoning_content_on_assistant_messages",
	]);
	if (requiresReasoningContentOnAssistantMessages !== undefined) {
		compat.requiresReasoningContentOnAssistantMessages = requiresReasoningContentOnAssistantMessages;
	}

	const supportsThinkingTokenBudget = readBoolean(raw, [
		"supportsThinkingTokenBudget",
		"supports_thinking_token_budget",
	]);
	if (supportsThinkingTokenBudget !== undefined) compat.supportsThinkingTokenBudget = supportsThinkingTokenBudget;

	const thinkingTokenBudgetField = readString(raw, ["thinkingTokenBudgetField", "thinking_token_budget_field"]);
	if (
		thinkingTokenBudgetField === "thinking_token_budget" ||
		thinkingTokenBudgetField === "thinking_budget" ||
		thinkingTokenBudgetField === "thinking_budget_tokens"
	) {
		compat.thinkingTokenBudgetField = thinkingTokenBudgetField;
	}

	return Object.keys(compat).length > 0 ? (compat as OpenAICompletionsCompat) : undefined;
}

function readDiscoveredModels(data: unknown): DiscoveredModel[] {
	if (!Array.isArray(data)) return [];
	const models: DiscoveredModel[] = [];
	for (const entry of data) {
		if (!isRecord(entry)) continue;
		const id = typeof entry.id === "string" ? entry.id : typeof entry.slug === "string" ? entry.slug : undefined;
		if (id === undefined || id.trim() === "") continue;

		const name = readString(entry, ["name", "display_name"]);
		const reasoning =
			readBoolean(entry, [
				"reasoning",
				"supportsReasoning",
				"supports_reasoning",
				"supportsThinking",
				"supports_thinking",
			]) ?? undefined;
		const contextWindow = readPositiveInt(entry, [
			"contextWindow",
			"context_window",
			"contextLength",
			"context_length",
			"max_model_len",
			"max_context_length",
			"maxContextLength",
			"max-context-length",
			"max_context_window",
			"maxContextWindow",
			"max_context_window_tokens",
			"max_context_tokens",
			"context_window_tokens",
		]);
		const maxTokens = readPositiveInt(entry, [
			"maxTokens",
			"maxOutputTokens",
			"max_output_tokens",
			"max_completion_tokens",
			"max_tokens",
		]);
		const input = readInput(entry);
		const compat = readCompat(entry);
		const thinkingLevelMap = readThinkingLevelMap(entry);

		models.push({
			id,
			...(name ? { name } : {}),
			...(reasoning !== undefined ? { reasoning } : {}),
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			...(input ? { input } : {}),
			...(compat ? { compat } : {}),
			...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		});
	}
	return models;
}

async function fetchModelList(url: string, apiKey: string): Promise<DiscoveryResult> {
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(10_000),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { models: [], error: `could not reach the endpoint: ${message}` };
	}

	if (!response.ok) {
		return { models: [], error: `the endpoint answered ${response.status} ${response.statusText}` };
	}

	let payload: { data?: unknown; models?: unknown };
	try {
		payload = (await response.json()) as { data?: unknown; models?: unknown };
	} catch {
		return { models: [], error: "the endpoint did not return a JSON model list" };
	}

	const models = readDiscoveredModels(Array.isArray(payload.data) ? payload.data : payload.models);
	if (models.length === 0) return { models: [], error: "the endpoint returned no models" };
	return { models };
}

/**
 * Merge the standard list with the CLIProxyAPI Codex (`client_version=cpa`) catalog.
 *
 * The standard `/models` answer is the registry truth for context/output limits, while the
 * Codex catalog only enriches fields the standard list does not report (chiefly thinking
 * metadata). The Codex catalog also fills template windows for models it does not know, so
 * a reported standard value must always win over the catalog's, never the other way around.
 * Models present in only one list are kept with that list's data.
 */
function mergeDiscoveredModels(standard: DiscoveredModel[], cliProxy: DiscoveredModel[]): DiscoveredModel[] {
	const cliProxyById = new Map(cliProxy.map((model) => [model.id, model]));
	const merged: DiscoveredModel[] = [];
	for (const standardModel of standard) {
		const cliProxyModel = cliProxyById.get(standardModel.id);
		if (!cliProxyModel) {
			merged.push(standardModel);
			continue;
		}
		cliProxyById.delete(standardModel.id);
		const model: DiscoveredModel = { ...cliProxyModel };
		if (standardModel.name !== undefined) model.name = standardModel.name;
		if (standardModel.reasoning !== undefined) model.reasoning = standardModel.reasoning;
		if (standardModel.contextWindow !== undefined) model.contextWindow = standardModel.contextWindow;
		if (standardModel.maxTokens !== undefined) model.maxTokens = standardModel.maxTokens;
		if (standardModel.input !== undefined) model.input = standardModel.input;
		if (standardModel.compat !== undefined) model.compat = standardModel.compat;
		if (standardModel.thinkingLevelMap !== undefined) model.thinkingLevelMap = standardModel.thinkingLevelMap;
		merged.push(model);
	}
	merged.push(...cliProxyById.values());
	return merged;
}

/** Fetch the model list of an OpenAI-compatible endpoint, including CLIProxyAPI Codex metadata when available. */
export async function discoverModels(baseUrl: string, apiKey: string): Promise<DiscoveryResult> {
	const url = `${baseUrl.replace(/\/+$/, "")}/models`;
	const standard = await fetchModelList(url, apiKey);
	if (standard.error) return standard;

	// CLIProxyAPI exposes richer thinking metadata with its Codex `client_version` catalog.
	const cliProxy = await fetchModelList(`${url}?client_version=cpa`, apiKey);
	if (cliProxy.error || cliProxy.models.length === 0) return standard;
	return { models: mergeDiscoveredModels(standard.models, cliProxy.models) };
}
