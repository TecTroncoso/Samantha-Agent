/**
 * Language-server configuration.
 *
 * The portable configuration can override the built-in server list in
 * `.samantha/lsp.json`. The built-in list only describes commands; a server is
 * started lazily when a file that it handles is queried, so a missing language
 * server never slows down startup.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isRecord, type LspConfig, type LspServerConfig } from "./types.ts";

/** The servers Samantha tries when no project configuration overrides them. */
const DEFAULT_SERVERS: Record<string, LspServerConfig> = {
	typescript: {
		command: "typescript-language-server",
		args: ["--stdio"],
		extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
	},
	python: {
		command: "pyright-langserver",
		args: ["--stdio"],
		extensions: [".py", ".pyi"],
	},
	go: {
		command: "gopls",
		extensions: [".go"],
	},
	rust: {
		command: "rust-analyzer",
		extensions: [".rs"],
	},
};

/** Options for loading language-server configuration. */
export interface LspConfigOptions {
	/** Whether a project-level configuration may start processes. */
	projectTrusted?: boolean;
}

/** The paths searched for an lsp.json file, in increasing precedence. */
export function lspConfigPaths(cwd: string, agentDir = getAgentDir(), projectTrusted = true): string[] {
	const globalPath = resolve(join(agentDir, "lsp.json"));
	// A portable agent directory can live inside the project, so its config is
	// project-owned and must not bypass the project trust decision.
	const paths = projectTrusted || !isInsideProject(cwd, globalPath) ? [globalPath] : [];
	if (projectTrusted) paths.push(resolve(join(cwd, ".samantha", "lsp.json")));
	return [...new Set(paths)];
}

/** Read and merge the language-server configuration for a project. */
export function loadLspConfig(cwd: string, agentDir = getAgentDir(), options: LspConfigOptions = {}): LspConfig {
	const [globalPath, projectPath] = lspConfigPaths(cwd, agentDir, options.projectTrusted !== false);
	const globalServers = readConfigServers(globalPath);
	const projectServers = projectPath && projectPath !== globalPath ? readConfigServers(projectPath) : {};

	// Project servers are routed first, then global servers, then the built-in
	// fallbacks. A project entry with the same name replaces the global entry.
	const servers: Record<string, LspServerConfig> = {};
	const configuredNames = new Set([...Object.keys(globalServers), ...Object.keys(projectServers)]);
	for (const [name, config] of Object.entries(projectServers)) {
		if (config.disabled) continue;
		servers[name] = normalizeServerConfig(config);
	}
	for (const [name, config] of Object.entries(globalServers)) {
		if (name in projectServers || config.disabled) continue;
		servers[name] = normalizeServerConfig(config);
	}
	for (const [name, config] of Object.entries(DEFAULT_SERVERS)) {
		if (configuredNames.has(name)) continue;
		servers[name] = normalizeServerConfig(config);
	}

	return { servers };
}

/** Read the servers from one configuration file, if it exists. */
function readConfigServers(path: string | undefined): Record<string, LspServerConfig> {
	if (!path || !existsSync(path)) return {};
	return parseConfigFile(readFileSync(path, "utf-8"), path).servers;
}

/** Parse the JSON boundary of an lsp.json file. */
function parseConfigFile(text: string, path: string): LspConfig {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid LSP configuration in ${path}: ${detail}`);
	}
	if (!isRecord(value)) {
		throw new Error(`Invalid LSP configuration in ${path}: expected an object with a "servers" object`);
	}
	const serverValues = "servers" in value ? value.servers : value;
	if (!isRecord(serverValues)) {
		throw new Error(`Invalid LSP configuration in ${path}: expected an object with a "servers" object`);
	}

	const servers: Record<string, LspServerConfig> = {};
	for (const [name, serverValue] of Object.entries(serverValues)) {
		if (!isRecord(serverValue)) {
			throw new Error(`Invalid LSP configuration in ${path}: server "${name}" must be an object`);
		}
		servers[name] = parseServerConfig(serverValue, path, name);
	}
	return { servers };
}

/** Parse one server entry from the configuration boundary. */
function parseServerConfig(value: Record<string, unknown>, path: string, name: string): LspServerConfig {
	if (value.disabled !== undefined && typeof value.disabled !== "boolean") {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has an invalid disabled value`);
	}
	const disabled = value.disabled === true;
	const command = parseCommand(value.command, path, name, disabled);
	if (value.args !== undefined && (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== "string"))) {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has invalid args`);
	}
	if (
		value.extensions !== undefined &&
		(!Array.isArray(value.extensions) || value.extensions.some((extension) => typeof extension !== "string"))
	) {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has invalid extensions`);
	}

	const languageIds = parseStringRecord(value.languageIds, path, name, "languageIds");
	const env = parseStringRecord(value.env, path, name, "env");
	const initializationOptions = parseObjectRecord(
		value.initializationOptions ?? value.initialization,
		path,
		name,
		"initializationOptions",
	);
	const cwd = value.cwd;
	if (cwd !== undefined && typeof cwd !== "string") {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has an invalid cwd`);
	}
	const startupTimeoutMs = parseTimeout(value.startupTimeoutMs, path, name, "startupTimeoutMs");
	const requestTimeoutMs = parseTimeout(value.requestTimeoutMs, path, name, "requestTimeoutMs");
	const args = Array.isArray(value.args) ? [...(command.args ?? []), ...(value.args as string[])] : command.args;

	return {
		...(command.command === undefined ? {} : { command: command.command }),
		...(args === undefined ? {} : { args }),
		...(Array.isArray(value.extensions) ? { extensions: value.extensions as string[] } : {}),
		...(languageIds ? { languageIds } : {}),
		...(env ? { env } : {}),
		...(initializationOptions ? { initializationOptions } : {}),
		...(typeof cwd === "string" ? { cwd } : {}),
		...(typeof value.disabled === "boolean" ? { disabled: value.disabled } : {}),
		...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
		...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }),
	};
}

/** Parse a command that can be a string or an argv-style array. */
function parseCommand(
	value: unknown,
	path: string,
	name: string,
	disabled: boolean,
): { command?: string; args?: string[] } {
	if (value === undefined) {
		if (disabled) return {};
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" needs a command`);
	}
	if (typeof value === "string") {
		if (value.trim() === "") {
			throw new Error(`Invalid LSP configuration in ${path}: server "${name}" needs a command`);
		}
		return { command: value };
	}
	if (Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === "string")) {
		const [command, ...args] = value as string[];
		if (!command || command.trim() === "") {
			throw new Error(`Invalid LSP configuration in ${path}: server "${name}" needs a command`);
		}
		return { command, args };
	}
	throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has an invalid command`);
}

/** Parse a record whose values must all be strings. */
function parseStringRecord(
	value: unknown,
	path: string,
	name: string,
	field: string,
): Record<string, string> | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value) || Object.values(value).some((entry) => typeof entry !== "string")) {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has invalid ${field}`);
	}
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, entry as string]));
}

/** Parse a record whose values are arbitrary JSON objects. */
function parseObjectRecord(
	value: unknown,
	path: string,
	name: string,
	field: string,
): Record<string, unknown> | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has invalid ${field}`);
	}
	return value;
}

/** Parse a positive timeout at the configuration boundary. */
function parseTimeout(value: unknown, path: string, name: string, field: string): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		throw new Error(`Invalid LSP configuration in ${path}: server "${name}" has an invalid ${field}`);
	}
	return value;
}

/** Normalize extensions and paths in one server configuration. */
function normalizeServerConfig(config: LspServerConfig): LspServerConfig {
	const extensions = config.extensions?.map((extension) => {
		const trimmed = extension.trim().toLowerCase();
		return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
	});
	const languageIds = config.languageIds
		? Object.fromEntries(
				Object.entries(config.languageIds).map(([extension, languageId]) => [
					normalizeExtension(extension),
					languageId,
				]),
			)
		: undefined;
	return {
		...config,
		...(extensions ? { extensions } : {}),
		...(languageIds ? { languageIds } : {}),
	};
}

/** Whether a path belongs to the project tree. */
function isInsideProject(cwd: string, path: string): boolean {
	const relativePath = relative(resolve(cwd), resolve(path));
	return (
		relativePath === "" ||
		(relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
	);
}

/** Normalize a file extension for lookup. */
export function normalizeExtension(extension: string): string {
	const trimmed = extension.trim().toLowerCase();
	return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

/** Resolve a server working directory against the project root. */
export function resolveServerCwd(root: string, configured: string | undefined): string {
	if (!configured) return root;
	return isAbsolute(configured) ? configured : resolve(root, configured);
}

/** The relative path of a file from the project root, for display. */
export function displayPath(path: string, root: string): string {
	const value = relative(root, path);
	return value && !value.startsWith("..") && !value.includes(":") ? value : path;
}
