import { foregroundAnsi, rgbColor } from "@earendil-works/pi-tui";
import { APP_NAME } from "../../../config.ts";
import { theme } from "../theme/theme.ts";

const CORAL = rgbColor(228, 138, 122);
const YELLOW = rgbColor(234, 182, 93);
const RESET = "\x1b[0m";

/**
 * The app wordmark: the first letter of the app name in coral, the rest in yellow.
 *
 * The brand colors stay fixed across themes; they follow the terminal's color mode.
 */
export function appWordmark(): string {
	const mode = theme.getColorMode();
	const [first, ...rest] = [...APP_NAME];
	return `${foregroundAnsi(CORAL, mode)}${first}${RESET}${foregroundAnsi(YELLOW, mode)}${rest.join("")}${RESET}`;
}
