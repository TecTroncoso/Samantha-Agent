/**
 * Discover the models of an OpenAI-compatible endpoint.
 *
 * The endpoint answers `GET <baseUrl>/models` with the models it exposes. A failure is reported
 * as such, not as an empty catalog: the user then names the model by hand instead of picking one.
 */

/** One model the endpoint exposes. */
export interface DiscoveredModel {
	id: string;
	name?: string;
}

/** The result of a discovery attempt. */
export interface DiscoveryResult {
	models: DiscoveredModel[];
	error?: string;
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

	let payload: { data?: Array<{ id?: unknown; name?: unknown }> };
	try {
		payload = (await response.json()) as { data?: Array<{ id?: unknown; name?: unknown }> };
	} catch {
		return { models: [], error: "the endpoint did not return a JSON model list" };
	}

	const models = (payload.data ?? [])
		.filter((entry) => typeof entry.id === "string" && entry.id.trim() !== "")
		.map((entry) => ({ id: entry.id as string, ...(typeof entry.name === "string" ? { name: entry.name } : {}) }));
	if (models.length === 0) return { models: [], error: "the endpoint returned no models" };
	return { models };
}
