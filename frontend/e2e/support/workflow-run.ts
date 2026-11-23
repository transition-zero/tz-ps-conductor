import { type ChildProcessByStdio, spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ConductorServer } from "./server";

const BACKEND = resolve(import.meta.dirname, "../../../backend");
const SCRIPT = resolve(import.meta.dirname, "start_workflow_run.py");
// HiGHS writes its banner to stdout when a solver is created, so the id is on a marked line.
const RUN_ID_PREFIX = "run-id ";

type ScriptProcess = ChildProcessByStdio<Writable, Readable, Readable>;

interface Script {
	child: ScriptProcess;
	ended: Promise<void>;
}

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

/** Starts the workflow of milestone 1 on a network as a notebook does, in a second process on the server's storage. */
export class WorkflowRuns {
	private readonly server: ConductorServer;
	private readonly scripts: Script[] = [];

	constructor(server: ConductorServer) {
		this.server = server;
	}

	/** Answers the run id while the run waits before its first solve. */
	async startRaiseGas(base: RaiseGasBase): Promise<HeldRun> {
		const script = this.startScript([
			base.project,
			base.network,
			"--hold-first-solve",
		]);
		const id = await readRunId(script);
		return {
			id,
			ended: script.ended,
			releaseFirstSolve: () => script.child.stdin.end(),
		};
	}

	async runRaiseGas(
		base: RaiseGasBase,
		options: RaiseGasOptions = {},
	): Promise<string> {
		const script = this.startScript([
			base.project,
			base.network,
			...passLimitArguments(options),
		]);
		const id = await readRunId(script);
		await script.ended;
		return id;
	}

	async stopScripts(): Promise<void> {
		await Promise.all(this.scripts.map(stopScript));
	}

	private startScript(args: string[]): Script {
		const child = spawn("uv", ["run", "--no-sync", "python", SCRIPT, ...args], {
			cwd: BACKEND,
			env: { ...process.env, TZ_PS_CONDUCTOR_CONFIG: this.server.config },
			stdio: ["pipe", "pipe", "pipe"],
		});
		const script = { child, ended: waitForEnd(child) };
		this.scripts.push(script);
		return script;
	}
}

function passLimitArguments({ maxPasses }: RaiseGasOptions): string[] {
	return maxPasses === undefined ? [] : ["--max-passes", String(maxPasses)];
}

function readRunId(script: Script): Promise<string> {
	return Promise.race([
		readRunIdLine(script.child),
		endedWithNoId(script.ended),
	]);
}

function readRunIdLine(child: ScriptProcess): Promise<string> {
	// The interface stays open after the id so the rest of stdout drains and the
	// script never blocks on a full pipe.
	const lines = createInterface({ input: child.stdout });
	return new Promise((found) => {
		lines.on("line", (line) => {
			if (line.startsWith(RUN_ID_PREFIX)) {
				found(line.slice(RUN_ID_PREFIX.length).trim());
			}
		});
	});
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

async function stopScript({ child, ended }: Script): Promise<void> {
	child.kill("SIGTERM");
	await ended.catch(() => undefined);
}
