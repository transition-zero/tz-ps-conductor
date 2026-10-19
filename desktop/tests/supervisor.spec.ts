import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	type BackendExit,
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

function supervise(mode: string, options: Partial<SupervisorOptions> = {}) {
	const recorded: Recorded = { ready: [], crashed: [], failed: [] };
	const supervisor = new BackendSupervisor(
		{
			command: process.execPath,
			args: [fakeBackend, "serve"],
			env: {
				...process.env,
				FAKE_BACKEND_MODE: mode,
				FAKE_BACKEND_STATE: state,
			},
		},
		{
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
		},
	);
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
	expect(recorded.ready[1]?.url).not.toBe(recorded.ready[0]?.url);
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
		"Composer is already running on the storage root /tmp/root; stop that process, or use another root",
	);
	expect(recorded.crashed).toEqual([]);
	expect(events().filter((line) => line.startsWith("start"))).toHaveLength(1);
});

test("fails when the backend cannot be started at all", async () => {
	// Arrange
	const recorded: Error[] = [];
	const supervisor = new BackendSupervisor(
		{ command: path.join(state, "no-such-backend"), args: [] },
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
});

test("kills a backend that does not report listening in time", async () => {
	// Arrange
	const { supervisor, recorded } = supervise("never-listen", {
		backoffMs: [],
		readyTimeoutMs: 300,
	});

	// Act
	supervisor.start();
	await expect.poll(() => recorded.failed.length).toBe(1);

	// Assert
	expect(recorded.failed[0]?.message).toMatch(/stopped 1 time\b/);
	await expect.poll(() => startedPids().some(isAlive)).toBe(false);
});
