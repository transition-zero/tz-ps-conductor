import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { ComposerServer } from "./server";

const BACKEND = resolve(import.meta.dirname, "../../../backend");
const SCRIPT = resolve(import.meta.dirname, "start_workflow_run.py");

const execute = promisify(execFile);

/** Runs the workflow of milestone 1 on a network as a notebook does, in a second process on the server's storage, and answers the run id once the run ends. */
export async function runRaiseGas(
	server: ComposerServer,
	project: string,
	network: string,
): Promise<string> {
	const { stdout } = await execute(
		"uv",
		["run", "--no-sync", "python", SCRIPT, project, network],
		{
			cwd: BACKEND,
			env: { ...process.env, TZ_PS_COMPOSER_CONFIG: server.config },
		},
	);
	return stdout.trim().split("\n").at(-1) ?? "";
}
