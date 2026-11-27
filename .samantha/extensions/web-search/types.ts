/**
 * Types for the web search tool: the provider contract and the shape of a result.
 */

/** Options that shape one search. */
export interface SearchOptions {
	/** Maximum number of results to return. */
	maxResults: number;
	/** API key, for the providers that need one. */
	apiKey?: string;
	/** Aborts the request when the tool call is cancelled. */
	signal?: AbortSignal;
}

/** One search result: a page the provider thinks answers the query. */
export interface SearchResult {
	/** Title of the page. */
	title: string;
	/** URL of the page. */
	url: string;
	/** Short excerpt from the page. */
	snippet: string;
}

/** A web search provider that turns a query into results. */
export interface SearchProvider {
	/** Identifier used in the `webSearch.provider` setting. */
	readonly id: string;
	/** Whether the provider needs an API key. */
	readonly needsApiKey: boolean;
	/** Run the search and return the results, newest and most relevant first. */
	search(query: string, options: SearchOptions): Promise<SearchResult[]>;
}
