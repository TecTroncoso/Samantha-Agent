/**
 * Chrome DevTools MCP server.
 *
 * Registers Chrome DevTools MCP and passes `--executablePath` when a Chrome/Chromium-compatible browser is found.
 * Chrome DevTools MCP uses Chrome DevTools Protocol; Firefox/Safari are not compatible.
 */

import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CHROME_DEVTOOLS_MCP_PACKAGE = "chrome-devtools-mcp@1.15.0";
const SERVER_NAME = "chrome-devtools";

function canRun(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function existingFile(paths: readonly (string | undefined)[]): string | undefined {
	for (const path of paths) {
		if (path === undefined || path.trim() === "") continue;
		if (existsSync(path) && canRun(path)) return path;
	}
	return undefined;
}

function findOnPath(executableNames: readonly string[]): string | undefined {
	const path = process.env.PATH;
	if (path === undefined) return undefined;
	const pathSeparator = process.platform === "win32" ? ";" : ":";
	const extensions = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
	for (const name of executableNames) {
		for (const directory of path.split(pathSeparator)) {
			const trimmedDirectory = directory.trim();
			if (trimmedDirectory === "") continue;
			for (const extension of extensions) {
				const candidate = join(trimmedDirectory, `${name}${extension}`);
				if (existsSync(candidate) && canRun(candidate)) return candidate;
			}
		}
	}
	return undefined;
}

function windowsBrowserCandidates(): string[][] {
	const localAppData = process.env.LOCALAPPDATA;
	const userProfile = process.env.USERPROFILE ?? homedir();
	const programFiles = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramW6432];
	const roots = [
		...programFiles,
		localAppData,
		localAppData === undefined ? undefined : join(localAppData, "Programs"),
		userProfile,
	].flatMap((root) => (root === undefined || root.trim() === "" ? [] : [root]));

	const underRoots = (...segments: string[]): string[] => roots.map((root) => join(root, ...segments));

	return [
		underRoots("Google", "Chrome", "Application", "chrome.exe"),
		underRoots("Google", "Chrome for Testing", "Application", "chrome.exe"),
		underRoots("Chromium", "Application", "chrome.exe"),
		underRoots("Google", "Chrome SxS", "Application", "chrome.exe"),
		underRoots("Google", "Chrome Beta", "Application", "chrome.exe"),
		underRoots("Google", "Chrome Dev", "Application", "chrome.exe"),
		underRoots("Microsoft", "Edge", "Application", "msedge.exe"),
		underRoots("BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
		underRoots("Vivaldi", "Application", "vivaldi.exe"),
		[...underRoots("Opera", "launcher.exe"), ...underRoots("Opera", "opera.exe")],
		underRoots("Arc", "Application", "Arc.exe"),
	];
}

function macBrowserCandidates(): string[][] {
	const home = homedir();
	const appRoots = ["/Applications", join(home, "Applications")];
	const apps = [
		["Google Chrome.app", "Google Chrome"],
		["Google Chrome for Testing.app", "Google Chrome for Testing"],
		["Chromium.app", "Chromium"],
		["Google Chrome Canary.app", "Google Chrome Canary"],
		["Google Chrome Beta.app", "Google Chrome Beta"],
		["Google Chrome Dev.app", "Google Chrome Dev"],
		["Microsoft Edge.app", "Microsoft Edge"],
		["Brave Browser.app", "Brave Browser"],
		["Vivaldi.app", "Vivaldi"],
		["Opera.app", "Opera"],
		["Arc.app", "Arc"],
	] as const;

	return apps.map(([appName, executableName]) =>
		appRoots.map((root) => join(root, appName, "Contents", "MacOS", executableName)),
	);
}

function linuxBrowserCandidates(): string[][] {
	return [
		[
			"/usr/bin/google-chrome",
			"/usr/bin/google-chrome-stable",
			"/opt/google/chrome/chrome",
			"/snap/bin/google-chrome",
		],
		["/usr/bin/google-chrome-for-testing", "/usr/bin/chrome-for-testing", "/opt/google/chrome-for-testing/chrome"],
		["/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/chromium/chromium", "/snap/bin/chromium"],
		["/usr/bin/google-chrome-beta", "/opt/google/chrome-beta/chrome"],
		["/usr/bin/google-chrome-unstable", "/opt/google/chrome-unstable/chrome"],
		[
			"/usr/bin/microsoft-edge",
			"/usr/bin/microsoft-edge-stable",
			"/opt/microsoft/msedge/msedge",
			"/snap/bin/microsoft-edge",
		],
		["/usr/bin/brave-browser", "/opt/brave.com/brave/brave", "/snap/bin/brave"],
		["/usr/bin/vivaldi", "/opt/vivaldi/vivaldi", "/snap/bin/vivaldi"],
		["/usr/bin/opera", "/opt/opera/opera", "/snap/bin/opera"],
	];
}

interface EnvironmentValue {
	name: string;
	value: string;
}

function environmentValue(names: readonly string[]): EnvironmentValue | undefined {
	for (const name of names) {
		const value = process.env[name];
		if (value !== undefined && value.trim() !== "") return { name, value: value.trim() };
	}
	return undefined;
}

function browserPathFromEnvironment(): string | undefined {
	const explicit = environmentValue([
		"SAMANTHA_BROWSER_PATH",
		"SAMANTHA_BROWSER_EXECUTABLE",
		"CHROME_DEVTOOLS_MCP_EXECUTABLE_PATH",
		"PUPPETEER_EXECUTABLE_PATH",
		"CHROME_PATH",
	]);
	if (explicit === undefined) return undefined;
	if (existsSync(explicit.value) && canRun(explicit.value)) return explicit.value;
	const onPath = findOnPath([explicit.value]);
	if (onPath !== undefined) return onPath;
	throw new Error(`${explicit.name} points to a non-executable browser: ${explicit.value}`);
}

/** Find a Chrome/Chromium-compatible browser executable, preferring official Chrome then other Chromium browsers. */
export function findBrowserExecutable(): string | undefined {
	const fromEnvironment = browserPathFromEnvironment();
	if (fromEnvironment !== undefined) return fromEnvironment;

	const platformCandidates =
		process.platform === "win32"
			? windowsBrowserCandidates()
			: process.platform === "darwin"
				? macBrowserCandidates()
				: linuxBrowserCandidates();

	for (const candidates of platformCandidates) {
		const known = existingFile(candidates);
		if (known !== undefined) return known;
	}

	const pathCandidates =
		process.platform === "win32"
			? ["chrome", "google-chrome", "chrome-for-testing", "chromium", "msedge", "brave", "vivaldi", "opera", "arc"]
			: [
					"google-chrome",
					"google-chrome-stable",
					"google-chrome-for-testing",
					"chrome-for-testing",
					"chromium",
					"chromium-browser",
					"microsoft-edge",
					"brave-browser",
					"vivaldi",
					"opera",
				];
	return findOnPath(pathCandidates);
}

export default function chromeDevtoolsMcp(pi: ExtensionAPI): void {
	const args = ["-y", CHROME_DEVTOOLS_MCP_PACKAGE, "--no-usage-statistics"];
	const browserUrl = environmentValue(["SAMANTHA_BROWSER_URL"])?.value;
	const wsEndpoint = environmentValue(["SAMANTHA_WS_ENDPOINT"])?.value;

	if (browserUrl !== undefined) {
		args.push(`--browserUrl=${browserUrl}`);
	} else if (wsEndpoint !== undefined) {
		args.push(`--wsEndpoint=${wsEndpoint}`);
	} else {
		const executablePath = findBrowserExecutable();
		if (executablePath === undefined) {
			throw new Error(
				"Chrome DevTools MCP needs Google Chrome or Chrome for Testing; other Chromium-family browsers may work. " +
					"No supported browser executable was found. Set SAMANTHA_BROWSER_PATH to a Chrome/Chromium executable, " +
					"SAMANTHA_BROWSER_URL=http://127.0.0.1:9222, or SAMANTHA_WS_ENDPOINT to a browser WebSocket endpoint. " +
					"Firefox and Safari are not supported.",
			);
		}
		args.push(`--executablePath=${executablePath}`);
	}

	pi.registerMcpServer(SERVER_NAME, {
		command: "npx",
		args,
		description:
			"Chrome DevTools MCP. Google Chrome and Chrome for Testing are officially supported; other Chromium-family browsers may work. Firefox/Safari are not supported.",
	});
}
