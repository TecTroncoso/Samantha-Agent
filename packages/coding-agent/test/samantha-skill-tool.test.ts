import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import skillToolExtension from "../../../.samantha/extensions/skill-tool.ts";
import type { ResourceLoader } from "../src/core/resource-loader.ts";
import type { Skill } from "../src/core/skills.ts";
import { createHarness, getMessageText, getToolResult } from "./suite/harness.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

let skillsDir: string;
let skill: Skill;

/** Run the skill tool with the given arguments and return the result. */
async function callSkill(params: { name?: string }): Promise<{ text: string; isError: boolean }> {
	const extensionsResult = await createTestExtensionsResult([skillToolExtension], skillsDir);
	const base = createTestResourceLoader({ extensionsResult });
	const resourceLoader: ResourceLoader = { ...base, getSkills: () => ({ skills: [skill], diagnostics: [] }) };
	const harness = await createHarness({ resourceLoader });
	try {
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("skill", params), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("use the skill");
		const result = getToolResult(harness, "skill");
		return { text: getMessageText(result), isError: result.isError === true };
	} finally {
		harness.cleanup();
	}
}

describe("skill tool", () => {
	beforeAll(() => {
		skillsDir = mkdtempSync(join(tmpdir(), "samantha-skill-"));
		const skillDir = join(skillsDir, "demo");
		mkdirSync(skillDir, { recursive: true });
		const filePath = join(skillDir, "SKILL.md");
		writeFileSync(
			filePath,
			"---\nname: demo\ndescription: A demo skill\n---\n\nDo the demo thing carefully.\n",
			"utf-8",
		);
		skill = {
			name: "demo",
			description: "A demo skill",
			filePath,
			baseDir: skillDir,
			sourceInfo: { path: filePath, source: "test", scope: "temporary", origin: "top-level", baseDir: skillDir },
			disableModelInvocation: false,
		};
	});

	afterAll(() => {
		rmSync(skillsDir, { recursive: true, force: true });
	});

	it("lists the available skills when no name is given", async () => {
		const result = await callSkill({});

		expect(result.isError).toBe(false);
		expect(result.text).toContain("- demo: A demo skill");
	});

	it("loads the body of the skill without its frontmatter", async () => {
		const result = await callSkill({ name: "demo" });

		expect(result.isError).toBe(false);
		expect(result.text).toContain('<skill name="demo"');
		expect(result.text).toContain("Do the demo thing carefully.");
		expect(result.text).not.toContain("description: A demo skill");
	});

	it("reports an unknown skill and lists the ones that exist", async () => {
		const result = await callSkill({ name: "missing" });

		expect(result.isError).toBe(true);
		expect(result.text).toContain('there is no skill named "missing"');
		expect(result.text).toContain("- demo: A demo skill");
	});
});
