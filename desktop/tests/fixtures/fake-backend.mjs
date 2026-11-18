// Stands in for `tz-ps-conductor serve`, keeping to the supervisor contract.
// FAKE_BACKEND_MODE picks a behaviour; FAKE_BACKEND_STATE is a directory that keeps
// a start count across restarts and records how each run stopped.
import {
	appendFileSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const state = process.env.FAKE_BACKEND_STATE;
const config = process.env.TZ_PS_CONDUCTOR_CONFIG;
// FAKE_BACKEND_MIGRATE=in-use answers as a backend does while another holds the old root,
// and =failed as one whose move failed;
// otherwise the old default folder is renamed, as the real move does, but only under a
// home a test made, never a developer's own.
if (process.argv[2] === "migrate-root") {
	record("migrate-root");
	if (process.env.FAKE_BACKEND_MIGRATE === "in-use") {
		process.exit(4);
	}
	if (process.env.FAKE_BACKEND_MIGRATE === "failed") {
		process.stderr.write(
			"tz-ps-conductor: error: the storage root /tmp/old was not moved: renaming it failed\n",
		);
		process.exit(5);
	}
	if (!realpathSync(homedir()).startsWith(realpathSync(tmpdir()))) {
		process.exit(1);
	}
	renameSync(
		path.join(homedir(), "tz-ps-composer"),
		path.join(homedir(), "tz-ps-conductor"),
	);
	process.exit(0);
}
// A config document's `fake_backend.mode` wins, so a restart can change the behaviour.
const mode =
	(config === undefined ? undefined : JSON.parse(config).fake_backend?.mode) ??
	process.env.FAKE_BACKEND_MODE ??
	"serve";
const portFlag = process.argv.indexOf("--port");
const port =
	config === undefined
		? portFlag === -1
			? 0
			: Number(process.argv[portFlag + 1])
		: (JSON.parse(config).http_server?.port ?? 0);

function record(line) {
	if (state !== undefined) {
		appendFileSync(path.join(state, "events"), `${process.pid} ${line}\n`);
	}
}

function countStart() {
	if (state === undefined) {
		return 1;
	}
	const file = path.join(state, "starts");
	let starts = 0;
	try {
		starts = Number(readFileSync(file, "utf8"));
	} catch {}
	starts += 1;
	writeFileSync(file, String(starts));
	return starts;
}

const start = countStart();
record(`start ${start} ${process.argv.slice(2).join(" ")}`);

if (config !== undefined) {
	record(`config port ${port}`);
	record(`document ${config}`);
	if (portFlag !== -1) {
		process.stderr.write(
			"tz-ps-conductor: error: --port cannot be used with TZ_PS_CONDUCTOR_CONFIG\n",
		);
		process.exit(2);
	}
}

// FAKE_BACKEND_ROOT_IN_USE is a storage folder another Conductor holds.
const held = process.env.FAKE_BACKEND_ROOT_IN_USE;
if (
	mode === "root-in-use" ||
	(held !== undefined &&
		config !== undefined &&
		JSON.parse(config).storage?.root_path === held)
) {
	process.stderr.write(
		"tz-ps-conductor: error: Conductor is already running on the storage root /tmp/root; stop that process, or use another root\n",
	);
	process.exit(4);
}

if (mode === "config-error") {
	process.stderr.write(
		"tz-ps-conductor: error: --port cannot be used while TZ_PS_CONDUCTOR_CONFIG is set\n",
	);
	process.exit(2);
}

if (mode === "long-traceback") {
	const frames = (count) =>
		Array.from(
			{ length: count },
			(_, index) => `  File "frame_${index}.py", line ${index}, in handler`,
		);
	process.stderr.write(
		[
			"Traceback (most recent call last):",
			...frames(200),
			"tz_ps_conductor.errors.InvalidConfigError: invalid 'compute' config: 1 validation error for ComputeConfig",
			...frames(400),
			"2026-10-28 15:21:06,097 ERROR uvicorn.error Application startup failed. Exiting.",
			"",
		].join("\n"),
	);
	process.exit(3);
}

// The tail of what the backend prints, and its exit code, when the app's lifespan
// refuses to start. FAKE_BACKEND_REFUSE names a top-level key of the config document
// that the lifespan refuses.
const refused = process.env.FAKE_BACKEND_REFUSE;
if (
	mode === "startup-failure" ||
	(refused !== undefined &&
		config !== undefined &&
		JSON.parse(config)[refused] !== undefined)
) {
	process.stderr.write(
		[
			"2026-10-28 15:21:06,096 ERROR uvicorn.error Traceback (most recent call last):",
			'  File "dependencies.py", line 177, in get_config',
			"pydantic_core._pydantic_core.ValidationError: 1 validation error for ComputeConfig",
			"",
			"The above exception was the direct cause of the following exception:",
			"",
			"Traceback (most recent call last):",
			'  File "dependencies.py", line 179, in get_config',
			"tz_ps_conductor.errors.InvalidConfigError: invalid 'compute' config: 1 validation error for ComputeConfig",
			"solve_memory_fraction",
			"  Input should be less than or equal to 0.95 [type=less_than_equal, input_value=2, input_type=int]",
			"    For further information visit https://errors.pydantic.dev/2.14/v/less_than_equal",
			"",
			"2026-10-28 15:21:06,097 ERROR uvicorn.error Application startup failed. Exiting.",
			"",
		].join("\n"),
	);
	process.exit(3);
}

// What the backend prints when start-up fails: the event, then a traceback whose last
// exception is not the reason, so a reason read from stderr would be wrong.
if (mode === "startup-failed-event" || mode === "root-in-use-event") {
	process.stdout.write(
		`${JSON.stringify({ event: "startup-failed", reason: "GitNotInstalledError", detail: 'storage.warehouse_settings.git_path is "/nope", which is not an executable' })}\n`,
	);
	process.stderr.write(
		[
			"Traceback (most recent call last):",
			'  File "dependencies.py", line 179, in get_warehouse',
			"tz_ps_datawarehouse.errors.GitNotInstalledError: from the traceback",
			"2026-10-28 15:21:06,097 ERROR uvicorn.error Application startup failed. Exiting.",
			"",
		].join("\n"),
	);
	process.exit(mode === "root-in-use-event" ? 4 : 3);
}

// How Python prints an exception group, inside the lines uvicorn logs around it.
if (mode === "exception-group") {
	process.stderr.write(
		[
			"2026-10-28 15:21:06,096 ERROR uvicorn.error Traceback (most recent call last):",
			"  + Exception Group Traceback (most recent call last):",
			'  |   File "app.py", line 664, in lifespan',
			"  | ExceptionGroup: unhandled errors in a TaskGroup (1 sub-exception)",
			"  +-+---------------- 1 ----------------",
			"    | Traceback (most recent call last):",
			'    |   File "dependencies.py", line 179, in get_warehouse',
			"    | tz_ps_datawarehouse.errors.GitNotInstalled: git is not installed",
			"    +------------------------------------",
			"2026-10-28 15:21:06,097 ERROR uvicorn.error Application startup failed. Exiting.",
			"",
		].join("\n"),
	);
	process.exit(3);
}

if (mode === "info-then-exit") {
	process.stderr.write("INFO:     Waiting for application startup.\n");
	process.exit(1);
}

if (mode === "exit-before-listening") {
	process.exit(1);
}

// FAKE_BACKEND_RUNS lists the statuses `GET /api/runs` answers, comma-separated. A
// `runs` file in FAKE_BACKEND_STATE, in the same form, replaces it while it exists.
function listRuns() {
	let listed = process.env.FAKE_BACKEND_RUNS ?? "";
	if (state !== undefined) {
		try {
			listed = readFileSync(path.join(state, "runs"), "utf8");
		} catch {}
	}
	return listed
		.split(",")
		.filter(Boolean)
		.map((status, index) => ({ id: `run-${index}`, status }));
}

const server = createServer((request, response) => {
	if (request.url?.startsWith("/api/runs")) {
		const runs = listRuns();
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({
				items: runs,
				total: runs.length,
				limit: 200,
				offset: 0,
			}),
		);
		return;
	}
	response.end("fake backend");
});

// The line uvicorn logs, and its exit code, when the port cannot be bound.
server.on("error", (error) => {
	process.stderr.write(
		`ERROR:    [Errno ${error.errno}] error while attempting to bind on address ('127.0.0.1', ${port}): address already in use\n`,
	);
	process.exit(3);
});

server.listen(port, "127.0.0.1", () => {
	if (mode === "never-listen") {
		return;
	}
	const url = `http://127.0.0.1:${server.address().port}/`;
	process.stdout.write(`Serving Conductor at ${url}\n`);
	process.stdout.write(
		`${JSON.stringify({ event: "starting", url: "http://127.0.0.1:1/" })}\n`,
	);
	process.stdout.write(`${JSON.stringify({ event: "listening", url })}\n`);
	record(`listening ${url}`);
	const crashes =
		mode === "crash-always" || (mode === "crash-once" && start === 1);
	if (crashes) {
		setTimeout(() => {
			record("crash");
			process.exit(3);
		}, 100);
	}
});

process.stdin.resume();
process.stdin.on("end", () => {
	if (mode === "ignore-stdin") {
		record("ignored stdin close");
		return;
	}
	record("stopped by stdin close");
	server.close();
	process.exit(0);
});
