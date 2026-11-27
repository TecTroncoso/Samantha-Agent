/**
 * Formatters: the commands that rewrite a file after the agent changes it.
 *
 * A formatter is a program that is already on this machine, or already in the
 * project's node_modules. Nothing here installs anything. A formatter applies to
 * a file when its command exists and, for the JavaScript formatters, when the
 * project declares the tool it would run.
 */

import { spawn } from "node:child_process";
import { access, constants, open, readFile, stat } from "node:fs/promises";
import { delimiter, dirname, extname, join, resolve } from "node:path";

/** A formatter: the extensions it handles and the command that rewrites the file. */
export interface FormatterDefinition {
	/** Name shown to the user and to the model. */
	name: string;
	/** File extensions this formatter handles, including the dot. */
	extensions: string[];
	/** Command to run. `$FILE` is replaced with the path of the file to format. */
	command: string[];
	/** Package the project must depend on for this formatter to apply. */
	requiresDependency?: string;
	/** Config file the project must have for this formatter to apply. */
	requiresConfig?: string[];
}

const JS_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"];
const STYLE_EXTENSIONS = [
	...JS_EXTENSIONS,
	".json",
	".jsonc",
	".yaml",
	".yml",
	".toml",
	".css",
	".scss",
	".less",
	".html",
	".md",
	".mdx",
	".vue",
	".svelte",
	".graphql",
];

/** The formatters Samantha knows about, in the order they are tried for a file. */
export const BUILTIN_FORMATTERS: FormatterDefinition[] = [
	{
		name: "prettier",
		extensions: STYLE_EXTENSIONS,
		command: ["prettier", "--write", "$FILE"],
		requiresDependency: "prettier",
	},
	{
		name: "biome",
		extensions: STYLE_EXTENSIONS,
		command: ["biome", "format", "--write", "$FILE"],
		requiresDependency: "@biomejs/biome",
		requiresConfig: ["biome.json", "biome.jsonc"],
	},
	{ name: "oxfmt", extensions: JS_EXTENSIONS, command: ["oxfmt", "$FILE"], requiresDependency: "oxfmt" },
	{ name: "gofmt", extensions: [".go"], command: ["gofmt", "-w", "$FILE"] },
	{ name: "rustfmt", extensions: [".rs"], command: ["rustfmt", "$FILE"] },
	{ name: "ruff", extensions: [".py", ".pyi"], command: ["ruff", "format", "$FILE"] },
	{ name: "black", extensions: [".py", ".pyi"], command: ["black", "$FILE"] },
	{ name: "shfmt", extensions: [".sh", ".bash"], command: ["shfmt", "-w", "$FILE"] },
	{
		name: "clang-format",
		extensions: [".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".hxx", ".m", ".mm"],
		command: ["clang-format", "-i", "$FILE"],
	},
];

/** What happened when a file was sent to the formatters. */
export type FormatOutcome =
	| { status: "formatted"; formatter: string; changed: boolean }
	| { status: "failed"; formatter: string; reason: string }
	| { status: "none" };

async function isRunnableFile(path: string): Promise<boolean> {
	try {
		const info = await stat(path);
		if (!info.isFile()) return false;
		if (await isPosixScript(path)) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Whether the file is a shell script, which Windows cannot start on its own.
 *
 * npm writes two files for every binary it installs on Windows: `name.cmd`, which Windows runs
 * through the command interpreter, and `name`, a shell script it cannot run. Starting the second
 * one fails with ENOENT, so it is not a candidate.
 */
async function isPosixScript(path: string): Promise<boolean> {
	if (process.platform !== "win32") return false;
	try {
		const handle = await open(path, "r");
		try {
			const header = Buffer.alloc(2);
			const { bytesRead } = await handle.read(header, 0, 2, 0);
			return bytesRead === 2 && header[0] === 0x23 && header[1] === 0x21;
		} finally {
			await handle.close();
		}
	} catch {
		return false;
	}
}

/**
 * The file names a command can have on this platform, in the order they should be tried.
 *
 * On Windows the name that carries an executable extension comes first, because the file without
 * an extension is the shell script npm writes next to it.
 */
function executableCandidates(name: string): string[] {
	if (process.platform !== "win32") return [name];
	if (extname(name)) return [name];
	return [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name];
}

/**
 * Every place the command can be, in the order they should be tried.
 *
 * The first one is the one the formatter runs. The rest are the fallback for a file that exists
 * but cannot be started, such as a shell script on Windows.
 */
export async function findExecutables(name: string, cwd: string): Promise<string[]> {
	const candidates = executableCandidates(name);
	const found: string[] = [];
	const add = async (path: string) => {
		if (await isRunnableFile(path)) found.push(path);
	};

	if (name.includes("/") || name.includes("\\")) {
		for (const candidate of candidates) await add(resolve(cwd, candidate));
		return found;
	}

	const localBin = join(cwd, "node_modules", ".bin");
	for (const candidate of candidates) await add(join(localBin, candidate));

	for (const directory of (process.env.PATH ?? "").split(delimiter)) {
		if (!directory) continue;
		for (const candidate of candidates) await add(join(directory, candidate));
	}
	return found;
}

/**
 * Locate a command: a path relative to the project, the project's
 * node_modules/.bin, or the PATH.
 */
export async function findExecutable(name: string, cwd: string): Promise<string | undefined> {
	return (await findExecutables(name, cwd))[0];
}

/**
 * Windows runs `.cmd` and `.bat` files through the command interpreter, so the
 * invocation goes through `cmd.exe` with the whole line quoted.
 */
function buildInvocation(executable: string, args: string[]): { command: string; args: string[] } {
	if (process.platform === "win32" && /\.(cmd|bat)$/i.test(executable)) {
		const comspec = process.env.ComSpec ?? "cmd.exe";
		const line = [executable, ...args].map((value) => `"${value.replace(/"/g, '""')}"`).join(" ");
		return { command: comspec, args: ["/d", "/s", "/c", `"${line}"`] };
	}
	return { command: executable, args };
}

async function fileStamp(path: string): Promise<string> {
	try {
		const info = await stat(path);
		return `${info.size}:${info.mtimeMs}`;
	} catch {
		return "missing";
	}
}

async function runFormatter(
	executable: string,
	args: string[],
	cwd: string,
): Promise<{ exitCode?: number; error?: string }> {
	const invocation = buildInvocation(executable, args);
	return new Promise((settle) => {
		const child = spawn(invocation.command, invocation.args, { cwd, stdio: "ignore", windowsHide: true });
		child.on("error", (error: Error) => settle({ error: error.message }));
		child.on("close", (code: number | null) => settle({ exitCode: code ?? undefined }));
	});
}

/** The first file named `name` in `directory` or any of its parents. */
async function findUp(directory: string, name: string): Promise<string | undefined> {
	let current = resolve(directory);
	while (true) {
		const candidate = join(current, name);
		try {
			const info = await stat(candidate);
			if (info.isFile()) return candidate;
		} catch {
			// Keep walking up: the file is not here.
		}
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

async function projectDependencies(cwd: string): Promise<Set<string>> {
	const packageJson = await findUp(cwd, "package.json");
	if (!packageJson) return new Set();
	try {
		const parsed = JSON.parse(await readFile(packageJson, "utf-8")) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
			peerDependencies?: Record<string, string>;
		};
		return new Set([
			...Object.keys(parsed.dependencies ?? {}),
			...Object.keys(parsed.devDependencies ?? {}),
			...Object.keys(parsed.peerDependencies ?? {}),
		]);
	} catch {
		return new Set();
	}
}

/**
 * Whether the project declares what the formatter needs: the package it runs,
 * or a config file that belongs to it. Formatters that need neither, such as
 * gofmt or rustfmt, apply wherever the command exists.
 */
export async function projectSupportsFormatter(definition: FormatterDefinition, cwd: string): Promise<boolean> {
	if (definition.requiresDependency) {
		const dependencies = await projectDependencies(cwd);
		if (!dependencies.has(definition.requiresDependency)) return false;
	}
	for (const configFile of definition.requiresConfig ?? []) {
		if (!(await findUp(cwd, configFile))) return false;
	}
	return true;
}

/**
 * Run the formatters that apply to `file`, in order, until one succeeds.
 * Returns the first formatter that ran cleanly, or the last failure.
 */
export async function formatFile(
	file: string,
	cwd: string,
	definitions: FormatterDefinition[],
): Promise<FormatOutcome> {
	const extension = extname(file).toLowerCase();
	const candidates = definitions.filter((definition) =>
		definition.extensions.some((candidate) => candidate.toLowerCase() === extension),
	);
	if (candidates.length === 0) return { status: "none" };

	let failure: FormatOutcome = { status: "none" };
	for (const definition of candidates) {
		const executables = await findExecutables(definition.command[0], cwd);
		if (executables.length === 0) continue;

		const before = await fileStamp(file);
		const args = definition.command.slice(1).map((argument) => (argument === "$FILE" ? file : argument));
		for (const executable of executables) {
			const run = await runFormatter(executable, args, cwd);
			if (run.error) {
				// The command could not be started: try the next file that carries the same command.
				failure = { status: "failed", formatter: definition.name, reason: run.error };
				continue;
			}
			if (run.exitCode !== 0) {
				failure = { status: "failed", formatter: definition.name, reason: `exited with code ${run.exitCode}` };
				break;
			}
			const after = await fileStamp(file);
			return { status: "formatted", formatter: definition.name, changed: before !== after };
		}
	}
	return failure;
}
