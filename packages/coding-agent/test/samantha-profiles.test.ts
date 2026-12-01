import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	loadProfiles,
	profilesPath,
	saveProfiles,
	selectProfile,
} from "../../../.samantha/extensions/profiles/discovery.ts";
import profilesExtension from "../../../.samantha/extensions/profiles/index.ts";
import { type AgentConfig, resolveModel, resolveThinking } from "../../../.samantha/extensions/subagent/agents.ts";
import { createHarness } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-profiles-agent-"));

/** Write the profiles file. */
function writeProfiles(value: unknown): void {
	writeFileSync(profilesPath(), JSON.stringify(value), "utf-8");
}

/** An agent configuration built by hand. */
function agent(config: Partial<AgentConfig>): AgentConfig {
	return {
		name: "explore",
		description: "Finds things",
		systemPrompt: "",
		source: "user",
		filePath: "",
		...config,
	};
}

describe("model profiles", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("reads a Gentle AI profile export as the selected profile", () => {
		writeProfiles({
			kind: "gentle-pi.agent_model_profile",
			version: 1,
			name: "opensource",
			config: {
				orchestrator: { model: "provider/orchestrator", thinking: "high" },
				"gentle-ai-explore": { model: "provider/explore", thinking: "medium" },
				"gentle-ai-worker": { thinking: "low" },
			},
		});

		const set = loadProfiles();
		expect(set.errors).toEqual([]);
		expect(set.active).toBe("opensource");
		const profile = selectProfile(set);
		expect(profile?.name).toBe("opensource");
		expect(profile?.config.orchestrator).toEqual({ model: "provider/orchestrator", thinking: "high" });
		expect(profile?.config["gentle-ai-worker"]).toEqual({ thinking: "low" });
	});

	it("reads a store and selects the active profile", () => {
		writeProfiles({
			kind: "gentle-pi.agent_model_profiles",
			version: 1,
			active: "second",
			profiles: {
				first: { orchestrator: { model: "provider/first" } },
				second: { orchestrator: { model: "provider/second", thinking: "xhigh" } },
			},
		});

		const set = loadProfiles();
		expect(set.errors).toEqual([]);
		expect(set.profiles.map((profile) => profile.name)).toEqual(["first", "second"]);
		expect(selectProfile(set)?.config.orchestrator?.model).toBe("provider/second");
	});

	it("drops unusable assignments and reports a missing active profile", () => {
		writeProfiles({
			profiles: {
				broken: { orchestrator: { model: "   " } },
				usable: { orchestrator: { model: "provider/model", thinking: "impossible" } },
			},
			active: "missing",
		});

		const set = loadProfiles();
		expect(set.profiles).toEqual([
			{ name: "usable", config: { orchestrator: { model: "provider/model", thinking: undefined } } },
		]);
		expect(set.active).toBeUndefined();
		expect(set.errors).toHaveLength(2);
		expect(selectProfile(set)).toBeUndefined();
	});

	it("reports a file that is not valid JSON", () => {
		writeFileSync(profilesPath(), "{ not json", "utf-8");

		const set = loadProfiles();
		expect(set.profiles).toEqual([]);
		expect(set.errors[0]).toContain("not valid JSON");
	});

	it("writes a store that loads back with the active profile", () => {
		saveProfiles(
			[
				{ name: "a", config: { orchestrator: { model: "provider/x", thinking: "high" } } },
				{ name: "b", config: { explore: { thinking: "low" } } },
			],
			"b",
		);

		const set = loadProfiles();
		expect(set.active).toBe("b");
		expect(selectProfile(set)?.name).toBe("b");
		expect(set.profiles.find((profile) => profile.name === "a")?.config.orchestrator).toEqual({
			model: "provider/x",
			thinking: "high",
		});
		expect(set.profiles.find((profile) => profile.name === "b")?.config.explore).toEqual({ thinking: "low" });
	});

	it("applies the orchestrator model and thinking level at session start", async () => {
		writeProfiles({
			kind: "gentle-pi.agent_model_profile",
			version: 1,
			name: "test",
			config: { orchestrator: { model: "faux/profile-target", thinking: "high" } },
		});
		const harness = await createHarness({
			models: [{ id: "faux-1" }, { id: "profile-target", reasoning: true }],
			extensionFactories: [profilesExtension],
		});
		try {
			await harness.session.bindExtensions({});
			expect(harness.session.model?.id).toBe("profile-target");
			expect(harness.session.thinkingLevel).toBe("high");
		} finally {
			harness.cleanup();
		}
	});

	it("leaves the model alone when the command line names one", async () => {
		writeProfiles({
			kind: "gentle-pi.agent_model_profile",
			version: 1,
			name: "test",
			config: { orchestrator: { model: "faux/profile-target" } },
		});
		const harness = await createHarness({
			models: [{ id: "faux-1" }, { id: "profile-target", reasoning: true }],
			extensionFactories: [profilesExtension],
		});
		process.argv.push("--model", "faux-1");
		try {
			await harness.session.bindExtensions({});
			expect(harness.session.model?.id).toBe("faux-1");
		} finally {
			process.argv.pop();
			process.argv.pop();
			harness.cleanup();
		}
	});

	it("leaves a subagent model alone", async () => {
		writeProfiles({
			kind: "gentle-pi.agent_model_profile",
			version: 1,
			name: "test",
			config: { orchestrator: { model: "faux/profile-target" } },
		});
		const harness = await createHarness({
			models: [{ id: "faux-1" }, { id: "profile-target", reasoning: true }],
			extensionFactories: [profilesExtension],
		});
		process.env.SAMANTHA_SUBAGENT = "1";
		try {
			await harness.session.bindExtensions({});
			expect(harness.session.model?.id).toBe("faux-1");
		} finally {
			delete process.env.SAMANTHA_SUBAGENT;
			harness.cleanup();
		}
	});
});

describe("subagent routing from a profile", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("lets the profile win over the agent file", () => {
		const explorer = agent({ model: "definition/model", thinking: "low" });
		expect(resolveModel(explorer, "parent/model", "profile/model")).toBe("profile/model");
		expect(resolveThinking(explorer, "medium", "high")).toBe("high");
	});

	it("falls back to the definition and then to the parent", () => {
		const explorer = agent({ model: "definition/model" });
		expect(resolveModel(explorer, "parent/model", undefined)).toBe("definition/model");
		expect(resolveThinking(explorer, "medium", undefined)).toBe("medium");
		expect(resolveThinking(agent({}), "medium", undefined)).toBe("medium");
	});

	it("reads inherit from the profile as the parent model", () => {
		expect(resolveModel(agent({ model: "definition/model" }), "parent/model", "inherit")).toBe("parent/model");
	});
});
