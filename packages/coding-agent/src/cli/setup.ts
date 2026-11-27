import { APP_NAME } from "../config.ts";
import { configureHttpDispatcher } from "../core/http-dispatcher.ts";

export function setupCli(): void {
	process.title = APP_NAME;
	// PI_CODING_AGENT stays the same in every build: other packages read it to detect that
	// they run inside a coding agent, not which coding agent it is.
	process.env.PI_CODING_AGENT = "true";
	process.env.AI_AGENT = APP_NAME.toLowerCase();
	process.emitWarning = (() => {}) as typeof process.emitWarning;

	// Configure undici before provider SDKs issue requests. Settings are applied
	// once SettingsManager has loaded global/project configuration.
	configureHttpDispatcher();
}
