import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BACKEND = resolve(import.meta.dirname, "../../../backend");
const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

export interface ConductorServer {
	url: string;
	root: string;
	// The server's TZ_PS_CONDUCTOR_CONFIG, for a second process on its storage.
	config: string;
	stop: () => Promise<void>;
}

function freePort(): Promise<number> {
	return new Promise((done, fail) => {
		const probe = createServer();
		probe.once("error", fail);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			probe.close(() => {
				if (address === null || typeof address === "string") {
					fail(new Error("No port was assigned."));
				} else {
					done(address.port);
				}
			});
		});
	});
}

function exited(child: ChildProcess): Promise<void> {
	return new Promise((done) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			done();
		} else {
			child.once("exit", () => done());
		}
	});
}

async function waitUntilReady(
	url: string,
	child: ChildProcess,
	output: () => string,
) {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(
				`tz-ps-conductor serve exited with ${child.exitCode}:\n${output()}`,
			);
		}
		try {
			const response = await fetch(`${url}api/projects`);
			if (response.ok) {
				return;
			}
		} catch {}
		await new Promise((wait) => setTimeout(wait, 100));
	}
	throw new Error(
		`tz-ps-conductor serve was not ready within ${READY_TIMEOUT_MS} ms:\n${output()}`,
	);
}

// Runs the venv's console script without syncing: a `uv run` that syncs would
// strip the dev group, and pre-commit with it, from the main checkout's venv.
export async function startServer(): Promise<ConductorServer> {
	const root = await mkdtemp(join(tmpdir(), "tz-ps-e2e-"));
	const port = await freePort();
	const url = `http://127.0.0.1:${port}/`;
	const config = JSON.stringify({
		storage: { root_path: root, warehouse_kind: "GIT" },
		http_server: { host: "127.0.0.1", port },
		logging: { file: null },
	});
	const child = spawn(
		"uv",
		["run", "--no-sync", "tz-ps-conductor", "serve", "--no-open"],
		{
			cwd: BACKEND,
			// TZ_PS_CONDUCTOR_SEED off: the server writes a demo project into an empty
			// storage root, and every test here starts from no projects.
			env: {
				...process.env,
				TZ_PS_CONDUCTOR_CONFIG: config,
				TZ_PS_CONDUCTOR_SEED: "0",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let log = "";
	const keep = (chunk: Buffer) => {
		log = (log + chunk.toString()).slice(-8_000);
	};
	child.stdout?.on("data", keep);
	child.stderr?.on("data", keep);

	const stop = async () => {
		const gone = exited(child);
		child.kill("SIGTERM");
		const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
		await gone;
		clearTimeout(timer);
		await rm(root, { recursive: true, force: true });
	};

	try {
		await waitUntilReady(url, child, () => log);
	} catch (error) {
		await stop();
		throw error;
	}
	return { url, root, config, stop };
}
