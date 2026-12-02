import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import goalExtension from "../../../.samantha/extensions/goal/index.ts";
import { parseVerdict } from "../../../.samantha/extensions/goal/judge.ts";
import { boot, type Goal, readGoal, replaceGoal, writeGoal } from "../../../.samantha/extensions/goal/state.ts";
import { createHarness } from "./suite/harness.ts";

const agentDir = mkdtempSync(join(tmpdir(), "samantha-goal-agent-"));

describe("goal verdict", () => {
	it("parses a verdict, tolerating a fence or prose", () => {
		expect(parseVerdict('{"verdict":"done","reason":"ok"}')).toEqual({ verdict: "done", reason: "ok" });
		expect(parseVerdict('```json\n{"verdict":"continue","reason":"x","next_step":"y"}\n```')).toEqual({
			verdict: "continue",
			reason: "x",
			next_step: "y",
		});
		expect(parseVerdict("nope")).toBeUndefined();
		expect(parseVerdict('{"verdict":"maybe","reason":"x"}')).toBeUndefined();
	});
});

describe("goal state", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("persists, reads, replaces and clears a goal per session", () => {
		const goal: Goal = {
			id: "g1",
			objective: "Ship",
			status: "active",
			rounds: 0,
			maxRounds: 50,
			stalls: 0,
			orchestratorMode: "organic",
			boot: "b",
			updatedAt: 1,
		};
		writeGoal("s1", goal);
		expect(readGoal("s1")).toMatchObject({ id: "g1", objective: "Ship", status: "active" });
		expect(readGoal("s2")).toBeUndefined();

		expect(replaceGoal("s1", goal, { ...goal, rounds: 1, updatedAt: 2 })).toBe(true);
		expect(readGoal("s1")?.rounds).toBe(1);
		// Stale expected goal does not overwrite a newer one.
		expect(replaceGoal("s1", goal, undefined)).toBe(false);

		writeGoal("s1", undefined);
		expect(readGoal("s1")).toBeUndefined();
	});
});

describe("/goal in a real session", () => {
	beforeAll(() => {
		process.env.SAMANTHA_CODING_AGENT_DIR = agentDir;
	});

	afterAll(() => {
		delete process.env.SAMANTHA_CODING_AGENT_DIR;
	});

	it("continues an active goal until maxRounds, then pauses", async () => {
		const harness = await createHarness({ extensionFactories: [goalExtension] });
		try {
			const session = harness.session;
			const id = session.sessionManager.getSessionId();
			writeGoal(id, {
				id: "g1",
				objective: "Ship",
				status: "active",
				rounds: 0,
				maxRounds: 1,
				stalls: 0,
				orchestratorMode: "organic",
				boot: boot(),
				updatedAt: 1,
			});
			harness.setResponses([
				fauxAssistantMessage("working"),
				fauxAssistantMessage('{"verdict":"continue","reason":"not yet","next_step":"do it"}'),
				// Second settle stops because rounds >= maxRounds before calling the judge again.
				fauxAssistantMessage("more work"),
			]);
			await session.prompt("work");

			const goal = readGoal(id);
			expect(goal?.rounds).toBe(1);
			expect(goal?.status).toBe("paused");
			expect(goal?.reason).toContain("Reached the limit");
		} finally {
			harness.cleanup();
		}
	});
});
