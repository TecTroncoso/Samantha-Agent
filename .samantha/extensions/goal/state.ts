/**
 * Goal state, persisted per Samantha session in `.samantha/goals/<session>.json`.
 *
 * A goal is not a Claude Code task or a Gentle Shell ODD document: it is an objective the parent
 * session keeps pursuing. OpenCode's `/goal` plugin is the model; the pause/resume/stall guards are
 * ours. Sessions start fresh, never resume a goal left active by another process.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const GOAL_STATUS = ["active", "paused", "complete"] as const;
export type GoalStatus = (typeof GOAL_STATUS)[number];

export const ORCHESTRATOR_MODES = ["organic", "full-delegation"] as const;
export type OrchestratorMode = (typeof ORCHESTRATOR_MODES)[number];

export interface Goal {
	id: string;
	objective: string;
	status: GoalStatus;
	rounds: number;
	maxRounds: number;
	stalls: number;
	/** Gentle Shell orchestration mode for this goal only; does not change other sessions/extensions. */
	orchestratorMode: OrchestratorMode;
	boot: string;
	reason?: string;
	updatedAt: number;
}

export const MAX_OBJECTIVE = 4000;
export const MAX_ROUNDS = 50;
export const MAX_STALLS = 3;
/** How long an active goal may sit idle, waiting on background work that never reports, before it pauses. */
export const WAIT_LIMIT = 30 * 60 * 1000;

let processBoot: string | undefined;

/** Identifies this process, so an active goal left by an earlier process pauses instead of resuming. */
export function boot(): string {
	if (processBoot === undefined) processBoot = crypto.randomUUID();
	return processBoot;
}

function goalPath(sessionId: string): string {
	return join(getAgentDir(), "goals", `${sessionId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
}

/** Read the goal of one session, or undefined when there is none or the file is unusable. */
export function readGoal(sessionId: string): Goal | undefined {
	const path = goalPath(sessionId);
	if (!existsSync(path)) return undefined;
	try {
		const goal = JSON.parse(readFileSync(path, "utf-8")) as Goal;
		if (goal.status === "complete") return undefined;
		return { ...goal, orchestratorMode: goal.orchestratorMode ?? "organic" };
	} catch {
		return undefined;
	}
}

/** Write or clear the goal of one session. */
export function writeGoal(sessionId: string, goal: Goal | undefined): void {
	const path = goalPath(sessionId);
	if (goal === undefined) {
		try {
			writeFileSync(path, JSON.stringify(null), "utf-8");
		} catch {
			// Clearing is best-effort: a lost goal must not stop the session.
		}
		return;
	}
	mkdirSync(join(getAgentDir(), "goals"), { recursive: true });
	writeFileSync(path, `${JSON.stringify(goal, null, 2)}\n`, "utf-8");
}

/** Replace only the goal the loop was decided on; a pause, clear or new goal since wins. */
export function replaceGoal(sessionId: string, expected: Goal, next: Goal | undefined): boolean {
	const current = readGoal(sessionId);
	if (current?.id !== expected.id || current.updatedAt !== expected.updatedAt || current.status !== expected.status) {
		return false;
	}
	writeGoal(sessionId, next);
	return true;
}
