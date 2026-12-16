import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { portFile } from "../src/port-memory.ts";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	readSettings,
} from "../src/settings.ts";
import {
	type BackendExit,
	type BackendLaunch,
	BackendStartError,
	BackendSupervisor,
	type ReadyBackend,
	RootInUseError,
	type SupervisorOptions,
} from "../src/supervisor.ts";

const fakeBackend = path.join(
	import.meta.dirname,
	"fixtures",
	"fake-backend.mjs",
);

interface Recorded {
	ready: ReadyBackend[];
	crashed: { exit: BackendExit; restartInMs: number }[];
	failed: Error[];
}

let state: string;

test.beforeEach(() => {
	state = mkdtempSync(path.join(tmpdir(), "fake-backend-"));
});

test.afterEach(() => {
	rmSync(state, { recursive: true, force: true });
});

// The fake refuses --port beside a config document, as the backend does.
function withoutConfig(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const { [CONFIG_VARIABLE]: _config, ...rest } = env;
	return rest;
}

function supervise(
	mode: string,
	options: Partial<SupervisorOptions> = {},
	commandFor: BackendLaunch = (port) => ({
		command: process.execPath,
		args: [fakeBackend, "serve", "--port", String(port)],
		env: {
			...withoutConfig(process.env),
			FAKE_BACKEND_MODE: mode,
			FAKE_BACKEND_STATE: state,
		},
	}),
) {
	const recorded: Recorded = { ready: [], crashed: [], failed: [] };
	const supervisor = new BackendSupervisor(commandFor, {
		backoffMs: [50],
		stableAfterMs: 60_000,
		readyTimeoutMs: 10_000,
		stopTimeoutMs: 5_000,
		...options,
		listener: {
			ready: (backend) => recorded.ready.push(backend),
			crashed: (exit, restartInMs) =>
				recorded.crashed.push({ exit, restartInMs }),
			failed: (error) => recorded.failed.push(error),
		},
	});
	return { supervisor, recorded };
}

function events() {
	try {
		return readFileSync(path.join(state, "events"), "utf8")
			.trim()
			.split("\n")
			.map((line) => line.slice(line.indexOf(" ") + 1));
	} catch {
		return [];
	}
}

function startedPids() {
	return readFileSync(path.join(state, "events"), "utf8")
		.trim()
		.split("\n")
		.filter((line) => line.split(" ")[1] === "start")
		.map((line) => Number(line.split(" ")[0]));
}

function isAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

test("starts the default launch when the shell holds a config document", async () => {
	// Arrange
	const shellConfig = process.env[CONFIG_VARIABLE];
	process.env[CONFIG_VARIABLE] = "{}";
	const { supervisor, recorded } = supervise("serve");
	try {
		// Act
		supervisor.start();
		await expect.poll(() => recorded.ready.length).toBe(1);
	} finally {
		try {
			await supervisor.stop();
		} finally {
			if (shellConfig === undefined) {
				delete process.env[CONFIG_VARIABLE];
			} else {
				process.env[CONFIG_VARIABLE] = shellConfig;
			}
		}
	}

	// Assert
	expect(recorded.failed).toEqual([]);
});

test("reports the URL of the listening line and no earlier one", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("serve");

	// Act
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Assert
	const [backend] = recorded.ready;
	expect(backend?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
	expect(events()).toContain(`listening ${backend?.url}`);
	const response = await fetch(backend?.url ?? "");
	expect(await response.text()).toBe("fake backend");
	await supervisor.stop();
});

test("stops the backend by closing its standard input", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("serve");
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Act
	await supervisor.stop();

	// Assert
	expect(events()).toContain("stopped by stdin close");
	expect(isAlive(recorded.ready[0]?.pid ?? 0)).toBe(false);
	expect(recorded.crashed).toEqual([]);
});

test("kills a backend that outlives the stop timeout", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("ignore-stdin", {
		stopTimeoutMs: 300,
	});
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Act
	await supervisor.stop();

	// Assert
	expect(events()).toContain("ignored stdin close");
	expect(isAlive(recorded.ready[0]?.pid ?? 0)).toBe(false);
});

test("restarts a crashed backend after the backoff and reports the crash", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("crash-once", {
		backoffMs: [50, 5_000],
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(2);

	// Assert
	expect(recorded.crashed).toEqual([
		{ exit: { code: 3, signal: null }, restartInMs: 50 },
	]);
	expect(recorded.ready[1]?.pid).not.toBe(recorded.ready[0]?.pid);
	expect(recorded.ready[1]?.url).toBe(recorded.ready[0]?.url);
	expect(recorded.failed).toEqual([]);
	await supervisor.stop();
});

test("gives up once every backoff step is spent", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("crash-always", {
		backoffMs: [20, 20],
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	expect(recorded.ready).toHaveLength(3);
	expect(recorded.crashed.map((crash) => crash.restartInMs)).toEqual([20, 20]);
	expect(recorded.failed[0]?.message).toMatch(/stopped 3 times/);
	await supervisor.stop();
});

test("starts the backoff again once a backend has stayed up", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("crash-always", {
		backoffMs: [20],
		stableAfterMs: 0,
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.crashed.length).toBeGreaterThan(2);

	// Assert
	expect(recorded.failed).toEqual([]);
	await supervisor.stop();
});

test("refuses a storage root another process holds, without restarting", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("root-in-use");

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	const [error] = recorded.failed;
	expect(error).toBeInstanceOf(RootInUseError);
	expect(error?.message).toBe(
		"Conductor is already running on the storage root /tmp/root; stop that process, or use another root",
	);
	expect(recorded.crashed).toEqual([]);
	expect(events().filter((line) => line.startsWith("start"))).toHaveLength(1);
});

test("fails at once with the backend's reason when it refuses its configuration", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("config-error");

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	const [error] = recorded.failed;
	expect(error).toBeInstanceOf(BackendStartError);
	expect(error?.message).toBe(
		"--port cannot be used while TZ_PS_CONDUCTOR_CONFIG is set",
	);
	expect(recorded.crashed).toEqual([]);
	expect(events().filter((line) => line.startsWith("start"))).toHaveLength(1);
});

test("fails when the backend cannot be started at all", async () => {
	// Arrange
	const recorded: Error[] = [];
	const supervisor = new BackendSupervisor(
		() => ({ command: path.join(state, "no-such-backend"), args: [] }),
		{
			backoffMs: [20],
			stableAfterMs: 60_000,
			readyTimeoutMs: 10_000,
			stopTimeoutMs: 1_000,
			listener: {
				ready: () => {},
				crashed: () => {},
				failed: (error) => recorded.push(error),
			},
		},
	);

	// Act
	supervisor.start();
	await expect.poll(() => recorded.length).toBe(1);

	// Assert
	expect(recorded[0]?.message).toContain("no-such-backend");
});

test("treats a backend that never reports listening as crashed", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("exit-before-listening", {
		backoffMs: [20],
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	expect(recorded.ready).toEqual([]);
	expect(recorded.crashed).toEqual([
		{ exit: { code: 1, signal: null }, restartInMs: 20 },
	]);
	expect(recorded.failed[0]).toMatchObject({ timedOut: false });
});

test("kills a backend that does not report listening in time", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("never-listen", {
		backoffMs: [],
		readyTimeoutMs: 2_000,
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	expect(recorded.failed[0]?.message).toMatch(/stopped 1 time\b/);
	expect(recorded.failed[0]).toMatchObject({ timedOut: true });
	await expect.poll(() => startedPids().some(isAlive)).toBe(false);
});

function portOf(backend: ReadyBackend | undefined) {
	return Number(new URL(backend?.url ?? "").port);
}

function startedWithPorts() {
	return events()
		.filter((line) => line.startsWith("start"))
		.map((line) => line.match(/--port (\d+)/)?.[1]);
}

function holdPort(): Promise<Server> {
	const server = createServer();
	return new Promise((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve(server)),
	);
}

test("asks the next launch's backend for the port the last one listened on", async () => {
	// Arrange
	const ports = portFile(path.join(state, "backend.json"));
	const first = supervise("serve", { ports });
	first.supervisor.start();
	await expect.poll(() => first.recorded.ready.length).toBe(1);
	await first.supervisor.stop();
	const second = supervise("serve", { ports });

	// Act
	second.supervisor.start();
	await expect.poll(() => second.recorded.ready.length).toBe(1);

	// Assert
	const port = portOf(first.recorded.ready[0]);
	expect(second.recorded.ready[0]?.url).toBe(first.recorded.ready[0]?.url);
	expect(startedWithPorts()).toEqual(["0", String(port)]);
	await second.supervisor.stop();
});

test("falls back to any port when the remembered one is taken, and remembers the new one", async () => {
	// Arrange
	const held = await holdPort();
	const heldPort = (held.address() as { port: number }).port;
	const file = path.join(state, "backend.json");
	writeFileSync(file, JSON.stringify({ port: heldPort }));
	const { supervisor, recorded } = supervise("serve", {
		ports: portFile(file),
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Assert
	const port = portOf(recorded.ready[0]);
	expect(port).not.toBe(heldPort);
	expect(startedWithPorts()).toEqual([String(heldPort), "0"]);
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ port });
	expect(recorded.crashed).toEqual([]);
	expect(recorded.failed).toEqual([]);
	await supervisor.stop();
	held.close();
});

test("ignores a corrupt port file", async () => {
	// Arrange
	const file = path.join(state, "backend.json");
	writeFileSync(file, "{ not json");
	const { supervisor, recorded } = supervise("serve", {
		ports: portFile(file),
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Assert
	expect(startedWithPorts()).toEqual(["0"]);
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
		port: portOf(recorded.ready[0]),
	});
	await supervisor.stop();
});

test("treats any other exit before listening on a remembered port as a crash", async () => {
	// Arrange
	const held = await holdPort();
	const heldPort = (held.address() as { port: number }).port;
	held.close();
	const file = path.join(state, "backend.json");
	writeFileSync(file, JSON.stringify({ port: heldPort }));
	const { supervisor, recorded } = supervise("exit-before-listening", {
		backoffMs: [20],
		ports: portFile(file),
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	expect(recorded.crashed).toEqual([
		{ exit: { code: 1, signal: null }, restartInMs: 20 },
	]);
	expect(startedWithPorts()).toEqual([String(heldPort), String(heldPort)]);
});

test("asks for the remembered port inside the config document, and for any port there when it is taken", async () => {
	// Arrange
	const held = await holdPort();
	const heldPort = (held.address() as { port: number }).port;
	const file = path.join(state, "backend.json");
	writeFileSync(file, JSON.stringify({ port: heldPort }));
	const { backend } = readSettings(
		{
			...process.env,
			[BACKEND_VARIABLE]: process.execPath,
			[CONFIG_VARIABLE]: "{}",
		},
		{ resourcesPath: state, home: state, platform: "linux" },
	);
	const { supervisor, recorded } = supervise(
		"serve",
		{ ports: portFile(file) },
		(port) => {
			const command = backend(port);
			return {
				...command,
				args: [fakeBackend, ...command.args],
				env: { ...command.env, FAKE_BACKEND_STATE: state },
			};
		},
	);

	// Act
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Assert
	expect(startedWithPorts()).toEqual([undefined, undefined]);
	expect(events().filter((line) => line.startsWith("config port"))).toEqual([
		`config port ${heldPort}`,
		"config port 0",
	]);
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
		port: portOf(recorded.ready[0]),
	});
	expect(recorded.failed).toEqual([]);
	await supervisor.stop();
	held.close();
});

for (const [mode, code, errorType] of [
	["config-error", 2, BackendStartError],
	["startup-failure", 3, BackendStartError],
	["root-in-use", 4, RootInUseError],
] as const) {
	test(`hands a trial start that exits with ${code} before listening back to its caller, without restarting or failing`, async () => {
		// Arrange
		const { supervisor, recorded } = supervise(mode, { backoffMs: [20] });

		// Act
		const result = await supervisor.startTrial();

		// Assert
		expect(result.outcome).toBe("refused");
		expect(result.outcome === "refused" && result.error).toBeInstanceOf(
			errorType,
		);
		expect(recorded.crashed).toEqual([]);
		expect(recorded.failed).toEqual([]);
		expect(events().filter((line) => line.startsWith("start"))).toHaveLength(1);
	});
}

test("gives the backend's last error line as a trial start's reason", async () => {
	// Arrange
	const { supervisor } = supervise("config-error");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result.outcome === "refused" && result.error.message).toBe(
		"--port cannot be used while TZ_PS_CONDUCTOR_CONFIG is set",
	);
});

test("gives the exception a refused start-up raised as its reason, not uvicorn's last line", async () => {
	// Arrange
	const { supervisor } = supervise("startup-failure");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result.outcome === "refused" && result.error.message).toBe(
		"invalid 'compute' config: 1 validation error for ComputeConfig",
	);
});

test("gives the detail of a startup-failed event as a refused start-up's reason, ahead of the traceback", async () => {
	// Arrange
	const { supervisor } = supervise("startup-failed-event");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result.outcome === "refused" && result.error).toBeInstanceOf(
		BackendStartError,
	);
	expect(result.outcome === "refused" && result.error.message).toBe(
		'storage.warehouse_settings.git_path is "/nope", which is not an executable',
	);
});

test("gives the detail of a startup-failed event as a held root's reason", async () => {
	// Arrange
	const { supervisor } = supervise("root-in-use-event");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result.outcome === "refused" && result.error).toBeInstanceOf(
		RootInUseError,
	);
	expect(result.outcome === "refused" && result.error.message).toBe(
		'storage.warehouse_settings.git_path is "/nope", which is not an executable',
	);
});

test("keeps the exception a refused start-up raised however much traceback surrounds it", async () => {
	// Arrange
	const { supervisor } = supervise("long-traceback");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result.outcome === "refused" && result.error.message).toBe(
		"invalid 'compute' config: 1 validation error for ComputeConfig",
	);
});

test("supervises a trial start that listens as any other start", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("crash-once", {
		backoffMs: [20],
	});

	// Act
	const result = await supervisor.startTrial();
	await expect.poll(() => recorded.ready.length).toBe(2);

	// Assert
	expect(result).toEqual({ outcome: "listening", backend: recorded.ready[0] });
	expect(recorded.crashed).toHaveLength(1);
	await supervisor.stop();
});

test("settles a trial start that a stop ends before it listens", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("never-listen");
	const trial = supervisor.startTrial();
	await expect.poll(() => events().length).toBeGreaterThan(0);

	// Act
	await supervisor.stop();

	// Assert
	expect(await trial).toEqual({ outcome: "stopped" });
	expect(recorded.failed).toEqual([]);
});

test("gives the innermost exception of an exception group as a refused start-up's reason", async () => {
	// Arrange
	const { supervisor } = supervise("exception-group");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result.outcome === "refused" && result.error.message).toBe(
		"git is not installed",
	);
});

test("gives a fixed reason, with the exit, when the backend printed only INFO lines", async () => {
	// Arrange
	const { supervisor } = supervise("info-then-exit");

	// Act
	const result = await supervisor.startTrial();

	// Assert
	expect(result).toEqual({
		outcome: "refused",
		error: new BackendStartError(
			"The server stopped as it started, with code 1",
		),
	});
	expect(
		result.outcome === "refused" &&
			result.error instanceof BackendStartError &&
			result.error.exit,
	).toEqual({ code: 1, signal: null });
});

test("starts nothing once closed, and settles a trial start as stopped", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("serve");
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);

	// Act
	await supervisor.close();
	supervisor.start();
	const trial = await supervisor.startTrial();

	// Assert
	expect(trial).toEqual({ outcome: "stopped" });
	expect(events().filter((line) => line.startsWith("start"))).toHaveLength(1);
});
