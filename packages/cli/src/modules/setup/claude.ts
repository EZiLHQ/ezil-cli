/**
 * `ezil setup claude` -- on an EZiL OS computer, set up stock Claude Code on EZiL AI and prove it with one reply.
 *
 * The work is the published r3 helper (claude-helper.generated.ts), byte-pinned. It is written to a private temporary
 * folder and run with Node, so the official claude CLI calls back into a plain Node script for its key, whether ezil runs
 * under Node (npm, the standalone dist/ezil.js) or as a compiled binary. The helper reads the member's Claude models through
 * the computer's signed-in relay and runs the official CLI for one tool-free, unsaved turn, succeeding only on the exact
 * one-time reply it asked for.
 *
 * Around it this command gives the Code assistant one stable result: `--json` prints it, and `--result-file` also writes
 * it, atomically, to a new file the assistant can read even when Code moved the command to the background and lost its
 * output. Only the helper's own summary lines are used; nothing prints a key, a token or the CLI's raw output.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, closeSync, constants, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, realpathSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

import { R3_HELPER_SHA256, R3_HELPER_SOURCE } from "./claude-helper.generated";

export const SETUP_CLAUDE_SCHEMA = "ezil.setup.claude.v1";
/** verified: a managed reply was proved. blocked: the helper gave a reason. timeout / unavailable: it could not finish or start. */
export type SetupClaudeStatus = "verified" | "blocked" | "timeout" | "unavailable" | "invalid-arguments";
export interface SetupClaudeResult {
	schema: typeof SETUP_CLAUDE_SCHEMA;
	ok: boolean;
	status: SetupClaudeStatus;
	message: string;
	model?: string;
	reply?: string;
	claudeCli?: string;
	models?: string[];
	/** Present, false, only when --result-file could not be written. */
	resultFileWritten?: false;
}

const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERIFIED = /^EZiL managed Claude Code is set up: ([a-z0-9][a-z0-9._-]{0,63}) replied (EZIL-SETUP-[0-9A-F]{12}) through this computer’s EZiL relay\.$/;
const BLOCKER = "EZiL Claude setup: ";
const MAX_OUTPUT = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 150_000;

const result = (status: SetupClaudeStatus, message: string): SetupClaudeResult => ({ schema: SETUP_CLAUDE_SCHEMA, ok: status === "verified", status, message });

/** The Node that runs the helper: this process when ezil itself runs under Node, otherwise `node` on PATH. */
export function nodeExecutable(env: NodeJS.ProcessEnv,
	runtime: { execPath: string; bun: string | undefined } = { execPath: process.execPath, bun: process.versions.bun }): string | null {
	if (runtime.bun === undefined) return runtime.execPath;
	for (const dir of (env["PATH"] ?? "").split(":").filter(isAbsolute)) {
		const candidate = join(dir, "node");
		try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* the next PATH entry */ }
	}
	return null;
}

/** The result of the helper's exit status and output: only its summary lines, never the rest. */
export function interpret(code: number | null, output: string, timedOutAfterMs: number | null): SetupClaudeResult {
	if (timedOutAfterMs !== null) return result("timeout", `Claude Code did not finish within ${Math.round(timedOutAfterMs / 1000)} s. No reply was verified.`);
	const lines = output.split("\n").map(line => line.trim()).filter(Boolean);
	const verified = lines.map(line => VERIFIED.exec(line)).find(match => match !== null);
	if (code === 0 && verified) {
		const success: SetupClaudeResult = { ...result("verified", verified[0]), model: verified[1]!, reply: verified[2]! };
		const cli = lines.find(line => line.startsWith("Official Claude CLI: "))?.slice("Official Claude CLI: ".length);
		const models = lines.find(line => line.startsWith("EZiL Claude models: "))?.slice("EZiL Claude models: ".length).split(", ").filter(id => MODEL.test(id));
		if (cli !== undefined && isAbsolute(cli)) success.claudeCli = cli;
		if (models !== undefined && models.length > 0) success.models = models;
		return success;
	}
	const reason = lines.find(line => line.startsWith(BLOCKER))?.slice(BLOCKER.length);
	return result("blocked", reason ?? (code === 0
		? "The setup helper finished without a verified reply. No reply was verified."
		: `The setup helper exited with status ${code ?? "unknown"} without a reason. No reply was verified.`));
}

export interface SetupClaudeOptions {
	env: NodeJS.ProcessEnv;
	model?: string;
	/** Tests: the Node to run the helper with, a shorter limit, and where the helper's private folder goes. */
	node?: string | null;
	timeoutMs?: number;
	tmp?: string;
}

/** Run the pinned helper's `setup` once and return its result. The helper's private folder is removed afterwards. */
export async function setupClaude(options: SetupClaudeOptions): Promise<SetupClaudeResult> {
	if (options.model !== undefined && !MODEL.test(options.model)) return result("invalid-arguments", "--model takes one model id from the member's EZiL catalog.");
	if (createHash("sha256").update(R3_HELPER_SOURCE).digest("hex") !== R3_HELPER_SHA256) return result("unavailable", "The built-in setup helper does not match its pin. No reply was verified.");
	const node = options.node === undefined ? nodeExecutable(options.env) : options.node;
	if (node === null) return result("unavailable", "Node.js is not on this computer's PATH, so the setup helper cannot run. No reply was verified.");
	try { return await runHelper(node, options); } catch {
		return result("unavailable", "The setup helper could not be prepared or started on this computer. No reply was verified.");
	}
}

async function runHelper(node: string, options: SetupClaudeOptions): Promise<SetupClaudeResult> {
	const limit = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const dir = mkdtempSync(join(options.tmp ?? tmpdir(), "ezil-setup-claude-"));
	try {
		const helper = join(dir, "ezil-provider-setup.mjs");
		writeFileSync(helper, R3_HELPER_SOURCE, { flag: "wx", mode: 0o600 });
		const child = spawn(node, [helper, "setup", ...(options.model === undefined ? [] : [options.model])], { stdio: ["ignore", "pipe", "pipe"], env: options.env });
		let output = "";
		let timedOut = false;
		const keep = (chunk: Buffer) => { if (output.length < MAX_OUTPUT) output += chunk.toString("utf8").slice(0, MAX_OUTPUT - output.length); };
		child.stdout.on("data", keep);
		child.stderr.on("data", keep);
		const stop = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, limit);
		const code = await new Promise<number | null>(resolve => {
			child.once("error", () => resolve(-1));
			child.once("close", status => resolve(status));
		});
		clearTimeout(stop);
		if (code === -1) return result("unavailable", "Could not start Node for the setup helper. No reply was verified.");
		return interpret(code, output, timedOut ? limit : null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const PRIVATE_DIRECTORY = "--result-file must be in a private directory you own (for example one made by mktemp -d), reached without links.";

/**
 * Why `path` cannot take a new result file, or null. Its directory must be the caller's own: a real 0700-style directory of
 * this user, at its canonical path, so nobody else can place or swap anything there. The file itself must not exist; only
 * ENOENT says so.
 */
export function resultFileProblem(path: string, uid = process.getuid?.() ?? -1): string | null {
	if (!isAbsolute(path)) return "--result-file must be an absolute path.";
	const parent = dirname(path);
	try {
		const stat = lstatSync(parent);
		if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0 || realpathSync(parent) !== parent) return PRIVATE_DIRECTORY;
	} catch { return PRIVATE_DIRECTORY; }
	try {
		lstatSync(path);
		return "--result-file names a file that already exists; give a new one.";
	} catch (error: unknown) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "--result-file cannot be checked; give a new path in your own private directory.";
	}
}

/** Write `value` to `path` as a whole new 0600 file: staged beside it, then linked, so it never replaces or follows anything. */
export function writeResultFile(path: string, value: SetupClaudeResult): void {
	const staged = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
	const fd = openSync(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
	try {
		try { writeSync(fd, `${JSON.stringify(value)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
		linkSync(staged, path);
	} finally {
		unlinkSync(staged);
	}
}

const USAGE = "Usage: ezil setup claude [--json] [--result-file <absolute path>] [--model <id>]";

/** `ezil setup <...>`: argument checks, the run, then the result file (first, so it exists however stdout fares) and stdout. */
export async function setupCommand(argv: readonly string[], env: NodeJS.ProcessEnv, out: (line: string) => void,
	run: (options: SetupClaudeOptions) => Promise<SetupClaudeResult> = setupClaude): Promise<number> {
	const json = argv.includes("--json");
	const values: Record<string, string> = {};
	let valid = argv[0] === "claude";
	for (let index = 1; index < argv.length; index++) {
		const argument = argv[index]!;
		if (argument === "--json") continue;
		const name = ["result-file", "model"].find(key => argument === `--${key}` || argument.startsWith(`--${key}=`));
		const value = name === undefined ? undefined : argument.includes("=") ? argument.slice(argument.indexOf("=") + 1) : argv[++index];
		if (name === undefined || value === undefined || value === "" || name in values) { valid = false; break; }
		values[name] = value;
	}
	const resultFile = values["result-file"];
	const problem = !valid ? USAGE : resultFile === undefined ? null : resultFileProblem(resultFile);
	if (problem !== null) {
		out(json ? JSON.stringify(result("invalid-arguments", problem)) : problem);
		return 2;
	}
	const outcome = await run({ env, ...(values["model"] === undefined ? {} : { model: values["model"] }) });
	let written = true;
	if (resultFile !== undefined) {
		// The model turn can take minutes: the directory is checked again, right before the write.
		try {
			if (resultFileProblem(resultFile) !== null) throw new Error("result directory changed");
			writeResultFile(resultFile, outcome);
		} catch { written = false; }
	}
	if (json) out(JSON.stringify(written ? outcome : { ...outcome, resultFileWritten: false } satisfies SetupClaudeResult));
	else if (outcome.ok) {
		out(outcome.message);
		if (outcome.claudeCli !== undefined) out(`Official Claude CLI: ${outcome.claudeCli}`);
		if (outcome.models !== undefined) out(`EZiL Claude models: ${outcome.models.join(", ")}`);
	} else out(`${BLOCKER}${outcome.message}`);
	if (!written && !json) out(`${BLOCKER}the result could not be written to ${resultFile}.`);
	return outcome.status === "invalid-arguments" ? 2 : outcome.ok && written ? 0 : 1;
}
