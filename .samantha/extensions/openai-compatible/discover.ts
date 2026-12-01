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

import type { OpenAICompletionsCompat } from "@earendil-works/pi-ai";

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

/** The provider value sent for each thinking level, or `null` when unsupported. */
export type ThinkingLevelMap = {
	off?: string | null;
	minimal?: string | null;
	low?: string | null;
	medium?: string | null;
	high?: string | null;
	xhigh?: string | null;
	max?: string | null;
};

/** The result of a discovery attempt. */
export interface DiscoveryResult {
	models: DiscoveredModel[];
	error?: string;
}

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

function readThinkingLevelMap(value: unknown): ThinkingLevelMap | undefined {
	if (!isRecord(value)) return undefined;
	const keys = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
	const map: ThinkingLevelMap = {};
	let any = false;
	for (const key of keys) {
		const entry = value[key];
		if (entry === null) {
			map[key] = null;
			any = true;
		} else if (typeof entry === "string") {
			map[key] = entry;
			any = true;
		}
	}
	return any ? map : undefined;
}

function readCompat(record: Record<string, unknown>): OpenAICompletionsCompat | undefined {
	const raw = isRecord(record.compat) ? record.compat : {};
	const compat: Record<string, unknown> = {};

	const supportsReasoningEffort = readBoolean(raw, ["supportsReasoningEffort", "supports_reasoning_effort"]);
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

/** Fetch the model list of an OpenAI-compatible endpoint. */
export async function discoverModels(baseUrl: string, apiKey: string): Promise<DiscoveryResult> {
	const url = `${baseUrl.replace(/\/+$/, "")}/models`;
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

	let payload: { data?: unknown };
	try {
		payload = (await response.json()) as { data?: unknown };
	} catch {
		return { models: [], error: "the endpoint did not return a JSON model list" };
	}

	const data = Array.isArray(payload.data) ? payload.data : [];
	const models: DiscoveredModel[] = [];
	for (const entry of data) {
		if (!isRecord(entry)) continue;
		const id = entry.id;
		if (typeof id !== "string" || id.trim() === "") continue;

		const name = readString(entry, ["name"]);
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
			"max_context_tokens",
			"context_window_tokens",
		]);
		const maxTokens = readPositiveInt(entry, [
			"maxTokens",
			"maxOutputTokens",
			"max_output_tokens",
			"max_completion_tokens",
		]);
		const input = readInput(entry);
		const compat = readCompat(entry);
		const thinkingLevelMap = readThinkingLevelMap(entry.thinkingLevelMap ?? entry.thinking_level_map);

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
	if (models.length === 0) return { models: [], error: "the endpoint returned no models" };
	return { models };
}
