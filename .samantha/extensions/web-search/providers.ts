/**
 * The web search providers.
 *
 * DuckDuckGo needs no API key, so it is the default and the tool works out of the box. Brave,
 * Tavily, and Exa need a key and return richer snippets.
 *
 * Every provider answers with untrusted content from the internet, so the tool that calls them
 * labels the results as such.
 */

import type { SearchOptions, SearchProvider, SearchResult } from "./types.ts";

const USER_AGENT = "Mozilla/5.0 (compatible; Samantha/1.0; +https://github.com/earendil-works/pi)";
const REQUEST_TIMEOUT_MS = 20_000;

/** Named HTML entities that show up in search result titles and snippets. */
const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	apos: "'",
	gt: ">",
	hellip: "...",
	laquo: "«",
	lt: "<",
	mdash: "-",
	nbsp: " ",
	ndash: "-",
	quot: '"',
	raquo: "»",
};

/** Replace HTML entities with the characters they stand for. */
function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
		if (entity.startsWith("#x")) {
			const code = Number.parseInt(entity.slice(2), 16);
			return Number.isFinite(code) ? String.fromCodePoint(code) : match;
		}
		if (entity.startsWith("#")) {
			const code = Number.parseInt(entity.slice(1), 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : match;
		}
		return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
	});
}

/** Turn a fragment of HTML into plain text. */
function toPlainText(html: string): string {
	return decodeEntities(html.replace(/<[^>]*>/g, " "))
		.replace(/\s+/g, " ")
		.trim();
}

/** The result title link of a DuckDuckGo result block. */
const RESULT_TITLE = /<a\b([^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;

/** The result excerpt of a DuckDuckGo result block. */
const RESULT_SNIPPET = /<a\b([^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;

/** Read a JSON object from a provider response, ignoring the fields we do not use. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

/** Read a string field from a provider response. */
function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/** Fetch a URL and return its body, with a timeout that also covers reading the body. */
async function requestText(url: string, init: RequestInit, signal: AbortSignal | undefined): Promise<string> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	const onAbort = (): void => controller.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		const response = await fetch(url, { ...init, signal: controller.signal });
		if (!response.ok) {
			throw new Error(`${response.status} ${response.statusText}`);
		}
		return await response.text();
	} finally {
		clearTimeout(timeout);
		signal?.removeEventListener("abort", onAbort);
	}
}

/** Fetch a URL and parse its body as JSON. */
async function requestJson(url: string, init: RequestInit, signal: AbortSignal | undefined): Promise<unknown> {
	const text = await requestText(url, init, signal);
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new Error("the provider returned a response that is not valid JSON");
	}
}

/** The API key a provider needs, or an error that says where to put it. */
function requireApiKey(options: SearchOptions, providerId: string): string {
	if (!options.apiKey) {
		throw new Error(
			`the ${providerId} provider needs an API key. Set ${providerId.toUpperCase()}_SEARCH_API_KEY or ` +
				'SAMANTHA_WEB_SEARCH_API_KEY, or store one in auth.json under "web-search"',
		);
	}
	return options.apiKey;
}

/** Resolve the real target of a DuckDuckGo result link, which is a redirect with the URL in it. */
function resolveDuckDuckGoLink(href: string): string {
	const absolute = href.startsWith("//") ? `https:${href}` : href;
	try {
		const url = new URL(absolute, "https://duckduckgo.com");
		return url.searchParams.get("uddg") ?? url.toString();
	} catch {
		return absolute;
	}
}

/** Search DuckDuckGo and read the result blocks out of the HTML it returns. */
async function searchDuckDuckGo(query: string, options: SearchOptions): Promise<SearchResult[]> {
	const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
	const html = await requestText(url, { headers: { "user-agent": USER_AGENT, accept: "text/html" } }, options.signal);

	const titles = [...html.matchAll(RESULT_TITLE)];
	const snippets = [...html.matchAll(RESULT_SNIPPET)];
	const results: SearchResult[] = [];

	for (const match of titles) {
		const href = /href="([^"]*)"/i.exec(match[1])?.[1];
		if (!href) continue;
		// The excerpt of a result follows its title in the page, so the first excerpt after the
		// title belongs to it. Pairing by index would break when a result has no excerpt.
		const snippet = snippets.find((candidate) => (candidate.index ?? 0) > (match.index ?? 0));
		results.push({
			title: toPlainText(match[2]),
			url: resolveDuckDuckGoLink(decodeEntities(href)),
			snippet: snippet ? toPlainText(snippet[2]) : "",
		});
		if (results.length >= options.maxResults) break;
	}

	return results;
}

/** Search Brave Search. */
async function searchBrave(query: string, options: SearchOptions): Promise<SearchResult[]> {
	const apiKey = requireApiKey(options, "brave");
	const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${options.maxResults}`;
	const body = await requestJson(
		url,
		{ headers: { "x-subscription-token": apiKey, accept: "application/json" } },
		options.signal,
	);
	const web = asRecord(asRecord(body)?.web);
	const entries = Array.isArray(web?.results) ? web.results : [];
	return entries.slice(0, options.maxResults).map((entry) => {
		const result = asRecord(entry) ?? {};
		return {
			title: asString(result.title),
			url: asString(result.url),
			snippet: asString(result.description),
		};
	});
}

/** Search Tavily. */
async function searchTavily(query: string, options: SearchOptions): Promise<SearchResult[]> {
	const apiKey = requireApiKey(options, "tavily");
	const body = await requestJson(
		"https://api.tavily.com/search",
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				api_key: apiKey,
				query,
				max_results: options.maxResults,
				search_depth: "basic",
				include_answer: false,
			}),
		},
		options.signal,
	);
	const entries = Array.isArray(asRecord(body)?.results) ? (asRecord(body)?.results as unknown[]) : [];
	return entries.slice(0, options.maxResults).map((entry) => {
		const result = asRecord(entry) ?? {};
		return {
			title: asString(result.title),
			url: asString(result.url),
			snippet: asString(result.content),
		};
	});
}

/** Search Exa. */
async function searchExa(query: string, options: SearchOptions): Promise<SearchResult[]> {
	const apiKey = requireApiKey(options, "exa");
	const body = await requestJson(
		"https://api.exa.ai/search",
		{
			method: "POST",
			headers: { "content-type": "application/json", "x-api-key": apiKey },
			body: JSON.stringify({
				query,
				numResults: options.maxResults,
				contents: { text: { maxCharacters: 400 } },
			}),
		},
		options.signal,
	);
	const entries = Array.isArray(asRecord(body)?.results) ? (asRecord(body)?.results as unknown[]) : [];
	return entries.slice(0, options.maxResults).map((entry) => {
		const result = asRecord(entry) ?? {};
		return {
			title: asString(result.title),
			url: asString(result.url),
			snippet: asString(result.text),
		};
	});
}

/** The DuckDuckGo provider, which needs no API key. */
export function createDuckDuckGoProvider(): SearchProvider {
	return { id: "duckduckgo", needsApiKey: false, search: searchDuckDuckGo };
}

/** The Brave Search provider. */
export function createBraveProvider(): SearchProvider {
	return { id: "brave", needsApiKey: true, search: searchBrave };
}

/** The Tavily provider. */
export function createTavilyProvider(): SearchProvider {
	return { id: "tavily", needsApiKey: true, search: searchTavily };
}

/** The Exa provider. */
export function createExaProvider(): SearchProvider {
	return { id: "exa", needsApiKey: true, search: searchExa };
}
