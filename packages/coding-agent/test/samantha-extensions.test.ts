import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";

const portableConfigDir = fileURLToPath(new URL("../../../.samantha", import.meta.url));
const hasPortableConfig = existsSync(join(portableConfigDir, "extensions"));

describe.skipIf(!hasPortableConfig)("Samantha extensions", () => {
	it("loads every extension of the portable config without errors", async () => {
		const loader = new DefaultResourceLoader({
			cwd: portableConfigDir,
			agentDir: portableConfigDir,
			noSkills: true,
			additionalSkillPaths: [join(portableConfigDir, "skills")],
		});
		await loader.reload();

		const { extensions, errors } = loader.getExtensions();
		expect(errors).toEqual([]);

		const tools = extensions.flatMap((extension) =>
			[...extension.tools.values()].map((tool) => tool.definition.name),
		);
		expect(tools).toContain("web_search");
		expect(tools).toContain("skill");
		expect(tools).toContain("worktree");
		expect(tools).toContain("lsp");

		const commands = extensions.flatMap((extension) =>
			[...extension.commands.values()].map((command) => command.name),
		);
		expect(commands).toContain("commit");
		expect(commands).toContain("security-review");
		expect(commands).toContain("statusline");
		expect(commands).toContain("rewind");
		expect(commands).toContain("worktree");
		expect(commands).toContain("lsp");
	});
});
