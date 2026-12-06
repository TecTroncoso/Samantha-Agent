/**
 * The "OpenAI Compatible" entry in `/login`'s "Sign in with an API key" list.
 *
 * Selecting it asks for an alias, an endpoint, and an API key, discovers the endpoint's models,
 * writes all discovered models to models.json, and lets the caller pick which model to use. The provider
 * shows up in `/model`; the command can be run again with a different alias to add another.
 */

import { createProvider } from "@earendil-works/pi-ai";
import type { ApiKeyCredential, ProviderAuthInteraction } from "@earendil-works/pi-ai/auth/types";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type DiscoveredModel, discoverModels } from "./discover.ts";
import { enableModelInSettings, readModelsFile, saveProvider } from "./models-file.ts";

/** The model a provider registers. */
interface ModelSpec {
	id: string;
	baseUrl: string;
	reasoning?: boolean;
	contextWindow?: number;
	maxTokens?: number;
	input?: ("text" | "image")[];
	compat?: DiscoveredModel["compat"];
	thinkingLevelMap?: DiscoveredModel["thinkingLevelMap"];
}

/** Safe defaults when an OpenAI-compatible endpoint does not report a value. */
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8192;

/** One chat model in Pi's `models.json` shape. */
function modelConfig(endpoint: string, model: ModelSpec) {
	return {
		id: model.id,
		name: model.id,
		baseUrl: endpoint,
		// OpenAI Compatible does not imply non-reasoning. Keep discovered truth, default permissive.
		reasoning: model.reasoning ?? true,
		input: model.input ?? ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: model.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
		maxTokens: model.maxTokens ?? DEFAULT_MAX_TOKENS,
		...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
		...(model.compat ? { compat: model.compat } : {}),
	};
}

/** Persist one provider in models.json and register it live. */
function addProvider(pi: ExtensionAPI, alias: string, endpoint: string, apiKey: string, modelSpecs: ModelSpec[]): void {
	const models = modelSpecs.map((model) => modelConfig(endpoint, model));
	saveProvider(alias, {
		baseUrl: endpoint,
		api: "openai-completions",
		apiKey,
		models,
	});
	pi.registerProvider(alias, {
		name: alias,
		baseUrl: endpoint,
		apiKey,
		api: "openai-completions",
		models,
	});
	enableModelInSettings(models.map((model) => `${alias}/${model.id}`));
}

/** The interactive login flow of the "OpenAI Compatible" entry. */
async function loginFlow(pi: ExtensionAPI, interaction: ProviderAuthInteraction): Promise<ApiKeyCredential> {
	const alias = (await interaction.prompt({ type: "text", message: "Provider alias (e.g. my-openai):" })).trim();
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(alias))
		throw new Error("The alias must use letters, digits, dots, dashes, or underscores.");

	const endpoint = (
		await interaction.prompt({ type: "text", message: "Endpoint (e.g. https://api.example.com/v1):" })
	).trim();
	if (!/^https?:\/\//.test(endpoint)) throw new Error("The endpoint must start with http:// or https://.");

	const apiKey = (await interaction.prompt({ type: "secret", message: "API key:" })).trim();
	if (!apiKey) throw new Error("An API key is required.");

	const discovery = await discoverModels(endpoint, apiKey);
	let modelId: string | undefined;
	if (discovery.models.length > 0) {
		const ids = discovery.models.map((model) => model.id);
		modelId = await interaction.prompt({
			type: "select",
			message: `Select default model for ${alias}?`,
			options: ids.map((id) => ({ id, label: id })),
		});
	} else {
		interaction.notify({ type: "info", message: discovery.error ?? "Could not discover the models." });
		modelId = (await interaction.prompt({ type: "text", message: "Model id to enable (e.g. gpt-4o):" })).trim();
	}
	if (!modelId) throw new Error("A model id is required.");

	const modelSpecs: ModelSpec[] =
		discovery.models.length > 0
			? discovery.models.map((model) => ({ ...model, baseUrl: endpoint }))
			: [{ id: modelId, baseUrl: endpoint }];
	addProvider(pi, alias, endpoint, apiKey, modelSpecs);
	interaction.notify({
		type: "info",
		message: `Provider "${alias}" added with ${modelSpecs.length} model${modelSpecs.length === 1 ? "" : "s"}; selected "${modelId}". Run /model to switch.`,
	});
	return { type: "api_key", key: apiKey };
}

/** Resolve the API key of a provider from models.json. */
function apiKeyFromModelsFile(providerId: string): string | undefined {
	const entry = readModelsFile().providers[providerId];
	return typeof entry?.apiKey === "string" && entry.apiKey.trim() !== "" ? entry.apiKey : undefined;
}

export default function openaiCompatibleProvider(pi: ExtensionAPI): void {
	pi.registerProvider(
		createProvider({
			id: "openai-compatible",
			name: "OpenAI Compatible",
			auth: {
				apiKey: {
					name: "OpenAI Compatible API key",
					login: (interaction) => loginFlow(pi, interaction),
					resolve: async ({ credential, signal }) => {
						signal.throwIfAborted();
						if (credential?.key) {
							return { auth: { apiKey: credential.key }, env: credential.env, source: "stored credential" };
						}
						const apiKey = apiKeyFromModelsFile("openai-compatible");
						if (apiKey) return { auth: { apiKey }, source: "models.json" };
						return undefined;
					},
				},
			},
			models: [],
			api: openAICompletionsApi(),
		}),
	);
}
