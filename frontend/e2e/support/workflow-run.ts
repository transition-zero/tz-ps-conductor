import { type ChildProcessByStdio, spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ComposerServer } from "./server";

const BACKEND = resolve(import.meta.dirname, "../../../backend");
const SCRIPT = resolve(import.meta.dirname, "start_workflow_run.py");

type ScriptProcess = ChildProcessByStdio<Writable, Readable, Readable>;

export interface RaiseGasBase {
	project: string;
	network: string;
}

export interface RaiseGasOptions {
	maxPasses?: number;
}

export interface StartedRun {
	id: string;
	ended: Promise<void>;
}

export interface HeldRun extends StartedRun {
	releaseFirstSolve: () => void;
}

/** Starts the workflow of milestone 1 on a network as a notebook does, in a second process on the server's storage, and answers the run id while the run waits before its first solve. */
export async function startRaiseGas(
	server: ComposerServer,
	base: RaiseGasBase,
): Promise<HeldRun> {
	const child = spawnScript(server, [
		base.project,
		base.network,
		"--hold-first-solve",
	]);
	const run = await readStartedRun(child);
	return { ...run, releaseFirstSolve: () => child.stdin.end() };
}

export async function runRaiseGas(
	server: ComposerServer,
	base: RaiseGasBase,
	options: RaiseGasOptions = {},
): Promise<string> {
	const child = spawnScript(server, [
		base.project,
		base.network,
		...passLimitArguments(options),
	]);
	const run = await readStartedRun(child);
	await run.ended;
	return run.id;
}

function spawnScript(server: ComposerServer, args: string[]): ScriptProcess {
	return spawn("uv", ["run", "--no-sync", "python", SCRIPT, ...args], {
		cwd: BACKEND,
		env: { ...process.env, TZ_PS_COMPOSER_CONFIG: server.config },
		stdio: ["pipe", "pipe", "pipe"],
	});
}

function passLimitArguments({ maxPasses }: RaiseGasOptions): string[] {
	return maxPasses === undefined ? [] : ["--max-passes", String(maxPasses)];
}

async function readStartedRun(child: ScriptProcess): Promise<StartedRun> {
	const ended = waitForEnd(child);
	const id = await Promise.race([readFirstLine(child), endedWithNoId(ended)]);
	return { id, ended };
}

async function readFirstLine(child: ScriptProcess): Promise<string> {
	const lines = createInterface({ input: child.stdout });
	const [line] = (await once(lines, "line")) as [string];
	return line.trim();
}

async function endedWithNoId(ended: Promise<void>): Promise<never> {
	await ended;
	throw new Error(`${SCRIPT} ended before it printed a run id.`);
}

function waitForEnd(child: ScriptProcess): Promise<void> {
	let log = "";
	child.stderr.on("data", (chunk: Buffer) => {
		log = (log + chunk.toString()).slice(-8_000);
	});
	return new Promise((done, fail) => {
		child.once("error", fail);
		child.once("close", (code) =>
			code === 0
				? done()
				: fail(new Error(`${SCRIPT} exited with ${code}:\n${log}`)),
		);
	});
}
