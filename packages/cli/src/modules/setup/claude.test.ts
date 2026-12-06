import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { R3_HELPER_SHA256, R3_HELPER_SOURCE } from "./claude-helper.generated";
import { interpret, nodeExecutable, resultFileProblem, SETUP_CLAUDE_SCHEMA, setupClaude, setupCommand, writeResultFile, type SetupClaudeResult } from "./claude";

const BIN = join(import.meta.dir, "../../../bin/ezil.ts");
const VERIFIED = "EZiL managed Claude Code is set up: claude-sonnet-5-5 replied EZIL-SETUP-0123456789AB through this computer’s EZiL relay.";
const REFUSED = 'EZiL Claude setup: Claude Code reported "Failed to authenticate. API Error: 403 model_not_included". No reply was verified.';
const OK_OUTPUT = `${VERIFIED}\nOfficial Claude CLI: /usr/local/lib/ezil/claude-code/2.1.337/claude\nEZiL Claude models: claude-sonnet-5-5, claude-haiku-5-5\n`;
const NOISE = `relay key ${"0".repeat(64)}`;

let dir = "";
let node = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "ezil-setup-claude-test-"));
	// A stand-in for Node: it records how it was called and what it was given, then answers as scripted by FAKE_*.
	writeFileSync(join(dir, "fake.js"), `const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const [helper, command, model] = process.argv.slice(2);
if (process.env.FAKE_REPORT) fs.writeFileSync(process.env.FAKE_REPORT, JSON.stringify({ helper, command, model: model ?? null,
  helperMode: fs.statSync(helper).mode & 0o777, dirMode: fs.statSync(path.dirname(helper)).mode & 0o777,
  sha: crypto.createHash("sha256").update(fs.readFileSync(helper)).digest("hex") }));
if (process.env.FAKE_SLEEP) setTimeout(() => {}, Number(process.env.FAKE_SLEEP));
else { process.stdout.write(process.env.FAKE_STDOUT ?? ""); process.stderr.write(process.env.FAKE_STDERR ?? ""); process.exitCode = Number(process.env.FAKE_EXIT ?? 0); }
`);
	mkdirSync(join(dir, "bin"));
	node = join(dir, "bin", "node");
	writeFileSync(node, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, "fake.js")}" "$@"\n`);
	chmodSync(node, 0o755);
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const env = (over: Record<string, string> = {}) => ({ PATH: "/usr/bin:/bin", ...over });

describe("the embedded helper", () => {
	test("is the published r3 helper byte for byte", () => {
		expect(R3_HELPER_SHA256).toBe("a1c38e8303899ff06f32579d6bd2c1b9f738645e90d8ce8b2dd65f9758cd1374");
		expect(createHash("sha256").update(R3_HELPER_SOURCE).digest("hex")).toBe(R3_HELPER_SHA256);
		expect(R3_HELPER_SOURCE.startsWith("#!/usr/bin/env node\n")).toBe(true);
	});

	test("runs with this process's Node, or with node on PATH under Bun", () => {
		expect(nodeExecutable({ PATH: "" }, { execPath: "/opt/node/bin/node", bun: undefined })).toBe("/opt/node/bin/node");
		expect(nodeExecutable({ PATH: `relative:${join(dir, "bin")}` }, { execPath: "/opt/ezil", bun: "1.3.14" })).toBe(node);
		expect(nodeExecutable({ PATH: "/nonexistent" }, { execPath: "/opt/ezil", bun: "1.3.14" })).toBeNull();
	});
});

describe("setupClaude", () => {
	test("a verified reply: the helper ran from a private folder with `setup`, and only its summary is kept", async () => {
		const report = join(dir, "report.json");
		const outcome = await setupClaude({ env: env({ FAKE_REPORT: report, FAKE_STDOUT: `${NOISE}\n${OK_OUTPUT}` }), node, model: "claude-sonnet-5-5" });
		expect(outcome).toEqual({ schema: SETUP_CLAUDE_SCHEMA, ok: true, status: "verified", message: VERIFIED, model: "claude-sonnet-5-5",
			reply: "EZIL-SETUP-0123456789AB", claudeCli: "/usr/local/lib/ezil/claude-code/2.1.337/claude", models: ["claude-sonnet-5-5", "claude-haiku-5-5"] });
		expect(JSON.stringify(outcome)).not.toContain("0".repeat(64));
		const seen = JSON.parse(readFileSync(report, "utf8"));
		expect(seen).toMatchObject({ command: "setup", model: "claude-sonnet-5-5", helperMode: 0o600, dirMode: 0o700, sha: R3_HELPER_SHA256 });
		expect(seen.helper).toMatch(/\/ezil-setup-claude-[^/]+\/ezil-provider-setup\.mjs$/);
		expect(existsSync(seen.helper)).toBe(false);
	});

	test("a refusal is blocked with the helper's own reason, and nothing else from its output", async () => {
		const outcome = await setupClaude({ env: env({ FAKE_STDOUT: `${NOISE}\n`, FAKE_STDERR: `${REFUSED}\n`, FAKE_EXIT: "1" }), node });
		expect(outcome).toEqual({ schema: SETUP_CLAUDE_SCHEMA, ok: false, status: "blocked",
			message: 'Claude Code reported "Failed to authenticate. API Error: 403 model_not_included". No reply was verified.' });
	});

	test("exit 0 without the verified line, or a failure without a reason, is never success", async () => {
		expect(await setupClaude({ env: env({ FAKE_STDOUT: "done\n" }), node })).toMatchObject({ ok: false, status: "blocked",
			message: "The setup helper finished without a verified reply. No reply was verified." });
		expect(await setupClaude({ env: env({ FAKE_STDOUT: `${VERIFIED}\n`, FAKE_EXIT: "3" }), node })).toMatchObject({ ok: false, status: "blocked",
			message: "The setup helper exited with status 3 without a reason. No reply was verified." });
		expect(interpret(0, `${VERIFIED.replace("EZIL-SETUP-0123456789AB", "EZIL-SETUP-NOPE")}\n`, null).ok).toBe(false);
	});

	test("a helper that does not finish in time is stopped and reported as a timeout", async () => {
		const started = Date.now();
		expect(await setupClaude({ env: env({ FAKE_SLEEP: "30000" }), node, timeoutMs: 300 })).toEqual({ schema: SETUP_CLAUDE_SCHEMA, ok: false,
			status: "timeout", message: "Claude Code did not finish within 0 s. No reply was verified." });
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	test("a helper folder that cannot be made, or a Node that cannot start, is unavailable without naming paths", async () => {
		const unprepared = await setupClaude({ env: env(), node, tmp: join(dir, "no-such-folder") });
		expect(unprepared).toEqual({ schema: SETUP_CLAUDE_SCHEMA, ok: false, status: "unavailable",
			message: "The setup helper could not be prepared or started on this computer. No reply was verified." });
		expect(await setupClaude({ env: env(), node: join(dir, "bin", "no-such-node") })).toEqual({ schema: SETUP_CLAUDE_SCHEMA, ok: false,
			status: "unavailable", message: "Could not start Node for the setup helper. No reply was verified." });
		expect(readdirSync(tmpdir()).filter(name => name.startsWith("ezil-setup-claude-") && !name.startsWith("ezil-setup-claude-test-"))).toEqual([]);
	});

	test("no Node, or a model that is not a catalog id, never starts anything", async () => {
		expect(await setupClaude({ env: env(), node: null })).toMatchObject({ ok: false, status: "unavailable" });
		const report = join(dir, "report.json");
		expect(await setupClaude({ env: env({ FAKE_REPORT: report }), node, model: "claude; rm -rf /" })).toMatchObject({ ok: false, status: "invalid-arguments" });
		expect(existsSync(report)).toBe(false);
	});
});

describe("--result-file", () => {
	const verified: SetupClaudeResult = { schema: SETUP_CLAUDE_SCHEMA, ok: true, status: "verified", message: VERIFIED };

	test("is written whole, private, and only as a new file", () => {
		const file = join(dir, "result.json");
		expect(resultFileProblem(file)).toBeNull();
		writeResultFile(file, verified);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(verified);
		expect(lstatSync(file).mode & 0o777).toBe(0o600);
		expect(resultFileProblem(file)).toBe("--result-file names a file that already exists; give a new one.");
		expect(() => writeResultFile(file, { ...verified, ok: false })).toThrow();
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(verified);
		expect(readdirSync(dir).filter(name => name.endsWith(".tmp"))).toEqual([]);
	});

	test("never follows or replaces a link, and needs an absolute path in a directory reached without links", () => {
		const target = join(dir, "target.json");
		const link = join(dir, "link.json");
		symlinkSync(target, link);
		expect(resultFileProblem(link)).toBe("--result-file names a file that already exists; give a new one.");
		expect(() => writeResultFile(link, verified)).toThrow();
		expect(existsSync(target)).toBe(false);
		expect(resultFileProblem("result.json")).toBe("--result-file must be an absolute path.");
		mkdirSync(join(dir, "real"), { mode: 0o700 });
		symlinkSync(join(dir, "real"), join(dir, "linked"));
		expect(resultFileProblem(join(dir, "linked", "result.json"))).toBe(PRIVATE);
		expect(resultFileProblem(join(dir, "missing", "result.json"))).toBe(PRIVATE);
		expect(resultFileProblem(join(dir, "real", "result.json"))).toBeNull();
	});

	test("needs the caller's own private directory, and treats only ENOENT as a missing file", () => {
		mkdirSync(join(dir, "shared"));
		chmodSync(join(dir, "shared"), 0o755);
		expect(resultFileProblem(join(dir, "shared", "result.json"))).toBe(PRIVATE);
		expect(resultFileProblem(join(dir, "result.json"), 12345)).toBe(PRIVATE);
		writeFileSync(join(dir, "file"), "");
		expect(resultFileProblem(join(dir, "file", "result.json"))).toBe(PRIVATE);
		expect(resultFileProblem(join(dir, `${"x".repeat(300)}.json`))).toBe("--result-file cannot be checked; give a new path in your own private directory.");
	});
});

const PRIVATE = "--result-file must be in a private directory you own (for example one made by mktemp -d), reached without links.";

describe("setupCommand", () => {
	const lines: string[] = [];
	beforeEach(() => { lines.length = 0; });
	const out = (line: string) => { lines.push(line); };
	const fixed = (outcome: SetupClaudeResult) => async () => outcome;
	const blocked: SetupClaudeResult = { schema: SETUP_CLAUDE_SCHEMA, ok: false, status: "blocked", message: "Claude Code reported \"403\". No reply was verified." };

	test("--json prints one result object and --result-file holds the same; the exit status follows it", async () => {
		const file = join(dir, "r.json");
		const verified: SetupClaudeResult = { schema: SETUP_CLAUDE_SCHEMA, ok: true, status: "verified", message: VERIFIED, model: "claude-sonnet-5-5" };
		expect(await setupCommand(["claude", "--json", "--result-file", file], env(), out, fixed(verified))).toBe(0);
		expect(lines.map(line => JSON.parse(line))).toEqual([verified]);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(verified);
		lines.length = 0;
		expect(await setupCommand(["claude", "--json", `--result-file=${join(dir, "b.json")}`], env(), out, fixed(blocked))).toBe(1);
		expect(JSON.parse(lines[0]!)).toEqual(blocked);
		expect(JSON.parse(readFileSync(join(dir, "b.json"), "utf8"))).toEqual(blocked);
	});

	test("bad arguments or an existing result file stop before anything runs", async () => {
		let ran = 0;
		const counting = async () => { ran++; return blocked; };
		writeFileSync(join(dir, "taken.json"), "mine\n");
		for (const argv of [["claude", "--json", "--result-file", join(dir, "taken.json")], ["claude", "--json", "--result-file", "rel.json"],
			["codex", "--json"], ["claude", "--json", "--model"], ["claude", "--json", "--model", "a", "--model", "b"], ["claude", "--json", "--verbose"]]) {
			lines.length = 0;
			expect(await setupCommand(argv, env(), out, counting)).toBe(2);
			expect(JSON.parse(lines[0]!)).toMatchObject({ schema: SETUP_CLAUDE_SCHEMA, ok: false, status: "invalid-arguments" });
		}
		expect(ran).toBe(0);
		expect(readFileSync(join(dir, "taken.json"), "utf8")).toBe("mine\n");
	});

	test("the result directory is checked again before writing: a change during the run means no file, and the run is not success", async () => {
		const verified: SetupClaudeResult = { schema: SETUP_CLAUDE_SCHEMA, ok: true, status: "verified", message: VERIFIED };
		const box = join(dir, "box");
		mkdirSync(box, { mode: 0o700 });
		const loosened = async () => { chmodSync(box, 0o755); return verified; };
		expect(await setupCommand(["claude", "--json", "--result-file", join(box, "r.json")], env(), out, loosened)).toBe(1);
		expect(JSON.parse(lines[0]!)).toEqual({ ...verified, resultFileWritten: false });
		expect(existsSync(join(box, "r.json"))).toBe(false);
		chmodSync(box, 0o700);
		lines.length = 0;
		const raced = async () => { writeFileSync(join(box, "s.json"), "someone else\n"); return verified; };
		expect(await setupCommand(["claude", "--json", "--result-file", join(box, "s.json")], env(), out, raced)).toBe(1);
		expect(JSON.parse(lines[0]!)).toMatchObject({ ok: true, resultFileWritten: false });
		expect(readFileSync(join(box, "s.json"), "utf8")).toBe("someone else\n");
	});

	test("without --json it prints the summary or the blocker line", async () => {
		expect(await setupCommand(["claude"], env(), out, fixed(blocked))).toBe(1);
		expect(lines).toEqual(['EZiL Claude setup: Claude Code reported "403". No reply was verified.']);
	});
});

test("the packaged Code skill runs this exact command, with the OS's managed path as the fallback, and reads the file", () => {
	const skill = readFileSync(join(import.meta.dir, "../../../../../skills/ezil-provider-setup/SKILL.md"), "utf8");
	expect(skill.startsWith("---\nname: ezil-provider-setup\n")).toBe(true);
	expect(skill).toContain("run `mktemp -d` and keep the folder it prints");
	expect(skill).toContain("`ezil setup claude --json --result-file <folder>/result.json`");
	expect(skill).toContain("Read `<folder>/result.json` with your file-reading tool");
	expect(skill).toContain("`/run/ezil/bin/ezil`");
	expect(skill).toContain("has already exited without creating the file");
	expect(skill).toContain('`"ok": true` and `"status": "verified"`');
	expect(skill).toContain("setup the claude code with ezil");
});

test("`ezil setup claude --json --result-file` through the real entry point and a Node on PATH", () => {
	const file = join(dir, "result.json");
	const run = spawnSync(process.execPath, [BIN, "setup", "claude", "--json", "--result-file", file], { encoding: "utf8",
		env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, HOME: dir, FAKE_STDOUT: OK_OUTPUT } });
	expect(run.status).toBe(0);
	const printed = JSON.parse(run.stdout.trim());
	expect(printed).toMatchObject({ schema: SETUP_CLAUDE_SCHEMA, ok: true, status: "verified", reply: "EZIL-SETUP-0123456789AB" });
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(printed);
	expect(run.stderr).toBe("");
});
