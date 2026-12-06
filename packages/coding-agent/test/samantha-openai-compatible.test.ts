import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { discoverModels } from "../../../.samantha/extensions/openai-compatible/discover.ts";
import openaiCompatibleExtension from "../../../.samantha/extensions/openai-compatible/index.ts";
import {
	enableModelInSettings,
	readModelsFile,
	saveProvider,
} from "../../../.samantha/extensions/openai-compatible/models-file.ts";
import { createHarness } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-openai-agent-"));

/** A fetch that answers with a model list. */
function fakeFetch(models: Array<{ id: string }>) {
	return vi.fn(async () => new Response(JSON.stringify({ data: models }), { status: 200 }));
}

describe("models.json", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("saves a provider and preserves the existing ones", () => {
		saveProvider("existing", { baseUrl: "https://old.example/v1" });
		saveProvider("new-one", { baseUrl: "https://new.example/v1", apiKey: "key", models: [{ id: "model-1" }] });

		const file = readModelsFile();
		expect(file.providers.existing?.baseUrl).toBe("https://old.example/v1");
		expect(file.providers["new-one"]?.baseUrl).toBe("https://new.example/v1");
		expect(file.providers["new-one"]?.models?.[0]?.id).toBe("model-1");
	});

	it("appends a model to enabledModels in settings.json", () => {
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: ["nvidia/model-a"] }), "utf-8");

		enableModelInSettings("new-one/model-1");

		const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(settings.enabledModels).toEqual(["nvidia/model-a", "new-one/model-1"]);
	});
});

describe("model discovery", () => {
	it("reads the model list of the endpoint", async () => {
		vi.stubGlobal("fetch", fakeFetch([{ id: "model-1" }, { id: "model-2" }]));

		const result = await discoverModels("https://api.example.com/v1", "key");

		expect(result.error).toBeUndefined();
		expect(result.models.map((model) => model.id)).toEqual(["model-1", "model-2"]);
		vi.unstubAllGlobals();
	});

	it("reads CLIProxyAPI context and thinking metadata from the OpenAI-compatible Codex catalog", async () => {
		const cliProxyFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("client_version=cpa")) {
				return new Response(
					JSON.stringify({
						models: [
							{
								slug: "model-1",
								context_window: 200_000,
								max_context_window: 200_000,
								max_tokens: 16_384,
								supported_reasoning_levels: [
									{ effort: "none" },
									{ effort: "minimal" },
									{ effort: "low" },
									{ effort: "medium" },
									{ effort: "high" },
									{ effort: "xhigh" },
									{ effort: "max" },
								],
								supports_reasoning_effort: true,
							},
						],
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({ data: [{ id: "model-1" }] }), { status: 200 });
		});
		vi.stubGlobal("fetch", cliProxyFetch);

		const result = await discoverModels("https://api.example.com/v1", "key");

		expect(result.error).toBeUndefined();
		expect(result.models[0]).toMatchObject({
			id: "model-1",
			contextWindow: 200_000,
			maxTokens: 16_384,
			compat: { supportsReasoningEffort: true, thinkingFormat: "openai" },
			thinkingLevelMap: {
				off: "none",
				minimal: "minimal",
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
		});
		expect(cliProxyFetch.mock.calls.some(([input]) => String(input).includes("client_version=cpa"))).toBe(true);
		vi.unstubAllGlobals();
	});

	it("prefers the standard context window over the CLIProxyAPI catalog template window", async () => {
		const mixedFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("client_version=cpa")) {
				return new Response(
					JSON.stringify({
						models: [
							{ slug: "model-1", context_window: 272_000, max_context_window: 272_000 },
							{ slug: "cpa-only", context_window: 500_000 },
						],
					}),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({
					data: [
						{ id: "model-1", context_length: 1_048_576, max_completion_tokens: 65_536 },
						{ id: "standard-only", context_length: 262_144 },
					],
				}),
				{ status: 200 },
			);
		});
		vi.stubGlobal("fetch", mixedFetch);

		const result = await discoverModels("https://api.example.com/v1", "key");

		expect(result.error).toBeUndefined();
		const model1 = result.models.find((model) => model.id === "model-1");
		// The standard registry value wins; the catalog's template window must not overwrite it.
		expect(model1).toMatchObject({ contextWindow: 1_048_576, maxTokens: 65_536 });
		expect(result.models.find((model) => model.id === "standard-only")).toMatchObject({ contextWindow: 262_144 });
		expect(result.models.find((model) => model.id === "cpa-only")).toMatchObject({ contextWindow: 500_000 });
		vi.unstubAllGlobals();
	});

	it("reads thinking and context-window metadata when the endpoint reports it", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							data: [
								{
									id: "reasoning-model",
									name: "Reasoning model",
									reasoning: true,
									context_window: 200_000,
									max_output_tokens: 16_000,
									supports_reasoning_effort: true,
									thinkingLevelMap: { high: "high", xhigh: null, max: "max" },
									input_modalities: ["text", "image"],
									compat: {
										supportsReasoningEffort: true,
										thinkingFormat: "openai",
										maxTokensField: "max_tokens",
									},
								},
								{ id: "plain-model", reasoning: false, max_model_len: 8192 },
							],
						}),
						{ status: 200 },
					),
			),
		);

		const result = await discoverModels("https://api.example.com/v1", "key");

		expect(result.error).toBeUndefined();
		const reasoning = result.models.find((model) => model.id === "reasoning-model");
		expect(reasoning).toMatchObject({
			reasoning: true,
			contextWindow: 200_000,
			maxTokens: 16_000,
			input: ["text", "image"],
			thinkingLevelMap: { high: "high", xhigh: null, max: "max" },
			compat: { supportsReasoningEffort: true, thinkingFormat: "openai", maxTokensField: "max_tokens" },
		});
		const plain = result.models.find((model) => model.id === "plain-model");
		expect(plain).toMatchObject({ reasoning: false, contextWindow: 8192 });
		expect(plain?.maxTokens).toBeUndefined();
		vi.unstubAllGlobals();
	});

	it("reports an endpoint that does not answer", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("no", { status: 401 })),
		);

		const result = await discoverModels("https://api.example.com/v1", "key");

		expect(result.models).toEqual([]);
		expect(result.error).toContain("401");
		vi.unstubAllGlobals();
	});
});

describe("the /login entry", () => {
	it("appears in the API key login providers", async () => {
		const harness = await createHarness({ extensionFactories: [openaiCompatibleExtension] });
		try {
			const provider = harness.session.modelRuntime
				.getProviders()
				.find((candidate) => candidate.id === "openai-compatible");

			expect(provider).toBeDefined();
			expect(provider?.auth.apiKey?.login).toBeDefined();
		} finally {
			harness.cleanup();
		}
	});

	it("runs the login flow and writes all discovered models", async () => {
		vi.stubGlobal("fetch", fakeFetch([{ id: "model-1" }, { id: "model-2" }]));

		const harness = await createHarness({ extensionFactories: [openaiCompatibleExtension] });
		try {
			const provider = harness.session.modelRuntime
				.getProviders()
				.find((candidate) => candidate.id === "openai-compatible");
			expect(provider).toBeDefined();

			const answers: Record<string, string> = {
				"Provider alias (e.g. my-openai):": "my-openai",
				"Endpoint (e.g. https://api.example.com/v1):": "https://api.example.com/v1",
				"API key:": "secret-key",
			};
			const credential = await provider!.auth.apiKey!.login!({
				signal: new AbortController().signal,
				prompt: async (prompt) => {
					if (prompt.type === "text" || prompt.type === "secret") return answers[prompt.message] ?? "";
					if (prompt.type === "select") return "model-1";
					return "";
				},
				notify: () => {},
			});

			expect(credential.key).toBe("secret-key");
			const file = readModelsFile();
			expect(file.providers["my-openai"]?.baseUrl).toBe("https://api.example.com/v1");
			expect(file.providers["my-openai"]?.apiKey).toBe("secret-key");
			expect(file.providers["my-openai"]?.models?.map((model) => model.id)).toEqual(["model-1", "model-2"]);
			// `reasoning` is no longer hardcoded false; `contextWindow`/`maxTokens` are read or defaulted.
			expect(file.providers["my-openai"]?.models?.[0]).toMatchObject({
				reasoning: true,
				contextWindow: 128_000,
				maxTokens: 8192,
				input: ["text"],
			});
		} finally {
			harness.cleanup();
			vi.unstubAllGlobals();
		}
	});
});
