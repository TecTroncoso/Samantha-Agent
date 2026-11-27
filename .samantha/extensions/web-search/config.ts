/**
 * Resolution of the web search provider and its API key.
 *
 * The provider comes from the `webSearch.provider` setting, or from the
 * SAMANTHA_WEB_SEARCH_PROVIDER environment variable for a one-off override.
 *
 * The API key never comes from a tracked file. It is read from the provider's own environment
 * variable, from SAMANTHA_WEB_SEARCH_API_KEY, or from auth.json in the agent directory, which
 * is gitignored.
 */

import { readStoredCredential, type Settings } from "@earendil-works/pi-coding-agent";
import { createBraveProvider, createDuckDuckGoProvider, createExaProvider, createTavilyProvider } from "./providers.ts";
import type { SearchProvider } from "./types.ts";

/** The providers the web search tool can use. */
export const WEB_SEARCH_PROVIDER_IDS = ["duckduckgo", "brave", "tavily", "exa"] as const;

/** The identifier of a web search provider. */
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDER_IDS)[number];

/** The provider used when the configuration names none. */
export const DEFAULT_WEB_SEARCH_PROVIDER: WebSearchProviderId = "duckduckgo";

/** The number of results returned when the configuration names none. */
export const DEFAULT_WEB_SEARCH_MAX_RESULTS = 5;

/** The provider factories, one per identifier. */
const PROVIDER_FACTORIES: Record<WebSearchProviderId, () => SearchProvider> = {
	duckduckgo: createDuckDuckGoProvider,
	brave: createBraveProvider,
	tavily: createTavilyProvider,
	exa: createExaProvider,
};

/** The environment variable that holds the API key of each provider. */
const PROVIDER_KEY_ENV: Record<WebSearchProviderId, string | undefined> = {
	duckduckgo: undefined,
	brave: "BRAVE_SEARCH_API_KEY",
	tavily: "TAVILY_API_KEY",
	exa: "EXA_API_KEY",
};

/** The resolved configuration of the web search tool. */
export interface WebSearchConfig {
	/** The provider to search with. */
	provider: SearchProvider;
	/** The API key, for the providers that need one. */
	apiKey?: string;
	/** The maximum number of results to return. */
	maxResults: number;
	/** A problem with the configuration, reported to the user. */
	problem?: string;
}

/** Whether a value names one of the known providers. */
function isProviderId(value: string): value is WebSearchProviderId {
	return (WEB_SEARCH_PROVIDER_IDS as readonly string[]).includes(value);
}

/** The API key stored in auth.json under the "web-search" entry. */
function storedApiKey(): string | undefined {
	const credential = readStoredCredential("web-search");
	if (!credential || credential.type !== "api_key") return undefined;
	return credential.key?.trim() || undefined;
}

/** The provider named by the settings or the environment, and why it was not used when it was not. */
function resolveProviderId(settings: Settings): { id: WebSearchProviderId; problem?: string } {
	const fromEnv = process.env.SAMANTHA_WEB_SEARCH_PROVIDER?.trim();
	const fromSettings = settings.webSearch?.provider;
	const candidate = fromEnv ?? fromSettings ?? DEFAULT_WEB_SEARCH_PROVIDER;
	if (isProviderId(candidate)) return { id: candidate };
	const origin = fromEnv ? "SAMANTHA_WEB_SEARCH_PROVIDER" : "the webSearch.provider setting";
	return {
		id: DEFAULT_WEB_SEARCH_PROVIDER,
		problem: `${origin} names the unknown provider "${candidate}". Using ${DEFAULT_WEB_SEARCH_PROVIDER} instead.`,
	};
}

/** The number of results to return, kept inside the range the schema allows. */
function resolveMaxResults(settings: Settings): number {
	const configured = settings.webSearch?.maxResults;
	if (configured === undefined) return DEFAULT_WEB_SEARCH_MAX_RESULTS;
	if (!Number.isInteger(configured)) return DEFAULT_WEB_SEARCH_MAX_RESULTS;
	return Math.min(Math.max(configured, 1), 20);
}

/** The API key for a provider, from the environment or from auth.json. */
function resolveApiKey(providerId: WebSearchProviderId): string | undefined {
	const providerEnv = PROVIDER_KEY_ENV[providerId];
	if (providerEnv) {
		const value = process.env[providerEnv]?.trim();
		if (value) return value;
	}
	return process.env.SAMANTHA_WEB_SEARCH_API_KEY?.trim() || storedApiKey();
}

/** Resolve the web search configuration from the settings and the environment. */
export function resolveWebSearchConfig(settings: Settings): WebSearchConfig {
	const { id, problem } = resolveProviderId(settings);
	const provider = PROVIDER_FACTORIES[id]();
	const apiKey = provider.needsApiKey ? resolveApiKey(id) : undefined;
	return {
		provider,
		apiKey,
		maxResults: resolveMaxResults(settings),
		problem:
			problem ??
			(provider.needsApiKey && !apiKey ? `${id} needs an API key. Set ${PROVIDER_KEY_ENV[id]}.` : undefined),
	};
}
