import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveWebSearchConfig } from "../../../.samantha/extensions/web-search/config.ts";
import webSearchExtension from "../../../.samantha/extensions/web-search/index.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createHarness, getMessageText, getToolResult } from "./suite/harness.ts";

/** The HTML the DuckDuckGo endpoint returns for a query with two results. */
const DUCKDUCKGO_HTML = `<!DOCTYPE html>
<html><body>
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ffirst&rut=abc">First &amp; best</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ffirst">The <b>first</b> snippet.</a>
</div>
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="https://example.org/second">Second</a>
  </h2>
  <a class="result__snippet" href="https://example.org/second">The second snippet.</a>
</div>
</body></html>`;

/** Stub the network with a DuckDuckGo answer, and return the mock for the assertions. */
function stubFetch(body: string): ReturnType<typeof vi.fn> {
	const fetchMock = vi.fn(async () => new Response(body, { status: 200 }));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

describe("web search tool", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("returns the results with the real target url", async () => {
		const fetchMock = stubFetch(DUCKDUCKGO_HTML);
		const harness = await createHarness({ extensionFactories: [webSearchExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("web_search", { query: "pi coding agent" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("search the web");

			const result = getToolResult(harness, "web_search");
			expect(result.isError).toBeFalsy();
			const text = getMessageText(result);
			expect(text).toContain("First & best");
			expect(text).toContain("https://example.com/first");
			expect(text).toContain("The first snippet.");
			expect(text).toContain("https://example.org/second");
			expect(text).toContain("The second snippet.");
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(String(fetchMock.mock.calls[0][0])).toContain("q=pi%20coding%20agent");
		} finally {
			harness.cleanup();
		}
	});

	it("labels the results as untrusted content", async () => {
		stubFetch(DUCKDUCKGO_HTML);
		const harness = await createHarness({ extensionFactories: [webSearchExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("web_search", { query: "anything" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("search the web");

			expect(getMessageText(getToolResult(harness, "web_search"))).toContain("Untrusted content");
		} finally {
			harness.cleanup();
		}
	});

	it("reports an empty query as an error", async () => {
		const fetchMock = stubFetch(DUCKDUCKGO_HTML);
		const harness = await createHarness({ extensionFactories: [webSearchExtension] });
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("web_search", { query: "   " }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("search the web");

			const result = getToolResult(harness, "web_search");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("the query is empty");
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			harness.cleanup();
		}
	});

	it("reports that a provider without an api key cannot be used", async () => {
		stubFetch(DUCKDUCKGO_HTML);
		vi.stubEnv("BRAVE_SEARCH_API_KEY", undefined);
		vi.stubEnv("SAMANTHA_WEB_SEARCH_API_KEY", undefined);
		const harness = await createHarness({
			extensionFactories: [webSearchExtension],
			settings: { webSearch: { provider: "brave" } },
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("web_search", { query: "anything" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("search the web");

			const result = getToolResult(harness, "web_search");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("BRAVE_SEARCH_API_KEY");
		} finally {
			harness.cleanup();
		}
	});

	it("sends the api key of the provider as a header", async () => {
		const fetchMock = vi.fn(
			async (_input: string | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
		);
		vi.stubGlobal("fetch", fetchMock);
		vi.stubEnv("BRAVE_SEARCH_API_KEY", "brave-key");
		const harness = await createHarness({
			extensionFactories: [webSearchExtension],
			settings: { webSearch: { provider: "brave" } },
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("web_search", { query: "anything" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("search the web");

			const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
			expect(headers["x-subscription-token"]).toBe("brave-key");
		} finally {
			harness.cleanup();
		}
	});
});

describe("web search configuration", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("uses duckduckgo when nothing is configured", () => {
		const config = resolveWebSearchConfig(SettingsManager.inMemory().getSettings());

		expect(config.provider.id).toBe("duckduckgo");
		expect(config.maxResults).toBe(5);
		expect(config.problem).toBeUndefined();
	});

	it("falls back to duckduckgo when the provider is unknown", () => {
		vi.stubEnv("SAMANTHA_WEB_SEARCH_PROVIDER", "not-a-provider");

		const config = resolveWebSearchConfig(SettingsManager.inMemory().getSettings());

		expect(config.provider.id).toBe("duckduckgo");
		expect(config.problem).toContain("not-a-provider");
	});

	it("keeps the number of results inside the range of the schema", () => {
		const settings = SettingsManager.inMemory({ webSearch: { maxResults: 99 } }).getSettings();

		expect(resolveWebSearchConfig(settings).maxResults).toBe(20);
	});
});
