/**
 * The "OpenAI Compatible" entry in `/login`'s "Sign in with an API key" list.
 *
 * Selecting it asks for an alias, an endpoint, and an API key, discovers the endpoint's models,
 * and writes the provider to models.json. After that the provider shows up in `/model`, and the
 * command can be run again with a different alias to add another.
 */

import { createProvider } from "@earendil-works/pi-ai";
import type { ApiKeyCredential, ProviderAuthInteraction } from "@earendil-works/pi-ai/auth/types";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discoverModels } from "./discover.ts";
import { enableModelInSettings, readModelsFile, saveProvider } from "./models-file.ts";

/** The model a provider registers. */
interface ModelSpec {
	id: string;
	baseUrl: string;
}

/** Persist one provider in models.json and register it live. */
function addProvider(pi: ExtensionAPI, alias: string, endpoint: string, apiKey: string, model: ModelSpec): void {
	saveProvider(alias, {
		baseUrl: endpoint,
		api: "openai-completions",
		apiKey,
		models: [
			{
				id: model.id,
				name: model.id,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 8192,
			},
		],
	});
	pi.registerProvider(alias, {
		name: alias,
		baseUrl: endpoint,
		apiKey,
		api: "openai-completions",
		models: [
			{
				id: model.id,
				name: model.id,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 8192,
			},
		],
	});
	enableModelInSettings(`${alias}/${model.id}`);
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
			message: `Enable which model of ${alias}?`,
			options: ids.map((id) => ({ id, label: id })),
		});
	} else {
		interaction.notify({ type: "info", message: discovery.error ?? "Could not discover the models." });
		modelId = (await interaction.prompt({ type: "text", message: "Model id to enable (e.g. gpt-4o):" })).trim();
	}
	if (!modelId) throw new Error("A model id is required.");

	addProvider(pi, alias, endpoint, apiKey, { id: modelId, baseUrl: endpoint });
	interaction.notify({
		type: "info",
		message: `Provider "${alias}" added with model "${modelId}". Run /model to switch to it.`,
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
