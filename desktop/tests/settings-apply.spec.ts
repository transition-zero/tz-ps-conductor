import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { portFile } from "../src/port-memory.ts";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	ROOT_VARIABLE,
	readSettings,
} from "../src/settings.ts";
import { applySettings } from "../src/settings-apply.ts";
import {
	BackendStartError,
	BackendSupervisor,
	type ReadyBackend,
	RootInUseError,
} from "../src/supervisor.ts";

const fakeBackend = path.join(
	import.meta.dirname,
	"fixtures",
	"fake-backend.mjs",
);
const PREVIOUS = '{\n    "fake_backend": { "mode": "serve" }\n}\n';

let state: string;
let home: string;

test.beforeEach(() => {
	state = mkdtempSync(path.join(tmpdir(), "desktop-settings-apply-"));
	home = path.join(state, "home");
});

test.afterEach(() => {
	rmSync(state, { recursive: true, force: true });
});

function configFile() {
	return path.join(home, "tz-ps-conductor", "config.json");
}

function writeConfig(text: string) {
	mkdirSync(path.dirname(configFile()), { recursive: true });
	writeFileSync(configFile(), text);
}

function documentsStartedWith() {
	return readFileSync(path.join(state, "events"), "utf8")
		.trim()
		.split("\n")
		.filter((line) => line.includes(" document "))
		.map((line) =>
			line.slice(line.indexOf(" document ") + " document ".length),
		);
}

async function startBackend() {
	const {
		[CONFIG_VARIABLE]: _config,
		[ROOT_VARIABLE]: _root,
		...env
	} = process.env;
	const { backend } = readSettings(
		{ ...env, [BACKEND_VARIABLE]: process.execPath },
		{ resourcesPath: state, home, platform: "linux" },
	);
	const recorded = { ready: [] as ReadyBackend[], failed: [] as Error[] };
	const supervisor = new BackendSupervisor(
		(port) => {
			const command = backend(port);
			return {
				...command,
				args: [fakeBackend, ...command.args],
				env: { ...command.env, FAKE_BACKEND_STATE: state },
			};
		},
		{
			backoffMs: [20],
			stableAfterMs: 60_000,
			readyTimeoutMs: 10_000,
			stopTimeoutMs: 5_000,
			ports: portFile(path.join(state, "backend.json")),
			listener: {
				ready: (ready) => recorded.ready.push(ready),
				crashed: () => {},
				failed: (error) => recorded.failed.push(error),
			},
		},
	);
	supervisor.start();
	await expect.poll(() => recorded.ready.length).toBe(1);
	return { supervisor, recorded };
}

test("restarts the backend with the new document, on the same port", async () => {
	// Arrange
	writeConfig(PREVIOUS);
	const { supervisor, recorded } = await startBackend();
	const document = {
		fake_backend: { mode: "serve" },
		durable: { worker_concurrency: 3 },
	};

	// Act
	const result = await applySettings(supervisor, configFile(), document);

	// Assert
	expect(result).toEqual({ outcome: "applied", backend: recorded.ready[1] });
	expect(recorded.ready[1]?.url).toBe(recorded.ready[0]?.url);
	expect(JSON.parse(readFileSync(configFile(), "utf8"))).toEqual(document);
	expect(documentsStartedWith().at(-1)).toContain('"worker_concurrency":3');
	await supervisor.stop();
});

for (const [mode, code, errorType] of [
	["config-error", 2, BackendStartError],
	["startup-failure", 3, BackendStartError],
	["root-in-use", 4, RootInUseError],
] as const) {
	test(`restores the previous document when the backend exits with ${code} before listening, and starts again on the same port`, async () => {
		// Arrange
		writeConfig(PREVIOUS);
		const { supervisor, recorded } = await startBackend();

		// Act
		const result = await applySettings(supervisor, configFile(), {
			fake_backend: { mode },
		});
		await expect.poll(() => recorded.ready.length).toBe(2);

		// Assert
		expect(result.outcome).toBe("rolled back");
		expect(result.outcome === "rolled back" && result.error).toBeInstanceOf(
			errorType,
		);
		expect(readFileSync(configFile(), "utf8")).toBe(PREVIOUS);
		expect(recorded.ready[1]?.url).toBe(recorded.ready[0]?.url);
		expect(recorded.failed).toEqual([]);
		await supervisor.stop();
	});
}

test("removes the document again when there was none before a refused one", async () => {
	// Arrange
	const { supervisor, recorded } = await startBackend();

	// Act
	const result = await applySettings(supervisor, configFile(), {
		fake_backend: { mode: "config-error" },
	});
	await expect.poll(() => recorded.ready.length).toBe(2);

	// Assert
	expect(result.outcome).toBe("rolled back");
	expect(existsSync(configFile())).toBe(false);
	await supervisor.stop();
});

test("starts the backend again, on the old document, when the new one cannot be written", async () => {
	// Arrange
	writeConfig(PREVIOUS);
	mkdirSync(`${configFile()}.${process.pid}.tmp`);
	const { supervisor, recorded } = await startBackend();

	// Act
	const result = await applySettings(supervisor, configFile(), {
		fake_backend: { mode: "serve" },
	});
	await expect.poll(() => recorded.ready.length).toBe(2);

	// Assert
	expect(result).toEqual({ outcome: "not written", error: expect.any(Error) });
	expect(readFileSync(configFile(), "utf8")).toBe(PREVIOUS);
	expect(recorded.ready[1]?.url).toBe(recorded.ready[0]?.url);
	await supervisor.stop();
});

test("starts the backend again when the previous document cannot be read", async () => {
	// Arrange
	writeConfig(PREVIOUS);
	const { supervisor, recorded } = await startBackend();
	rmSync(configFile());
	mkdirSync(configFile());

	// Act
	const result = await applySettings(supervisor, configFile(), {
		fake_backend: { mode: "serve" },
	});
	await expect.poll(() => recorded.ready.length).toBe(2);

	// Assert
	expect(result).toEqual({ outcome: "not written", error: expect.any(Error) });
	expect(recorded.ready[1]?.url).toBe(recorded.ready[0]?.url);
	await supervisor.stop();
});

test("puts the previous document back by replacing the file, not by writing into it", async () => {
	// Arrange
	writeConfig(PREVIOUS);
	const { supervisor, recorded } = await startBackend();
	let during: number | undefined;
	const watching = {
		start: () => supervisor.start(),
		stop: () => supervisor.stop(),
		startTrial: async () => {
			const trial = await supervisor.startTrial();
			during = statSync(configFile()).ino;
			return trial;
		},
	};

	// Act
	await applySettings(watching, configFile(), {
		fake_backend: { mode: "config-error" },
	});
	await expect.poll(() => recorded.ready.length).toBe(2);

	// Assert
	expect(readFileSync(configFile(), "utf8")).toBe(PREVIOUS);
	expect(statSync(configFile()).ino).not.toBe(during);
	await supervisor.stop();
});

test("starts the backend again when the previous document cannot be put back, and says so", async () => {
	// Arrange
	writeConfig(PREVIOUS);
	const { supervisor } = await startBackend();
	const calls: string[] = [];
	const blocked = {
		start: () => {
			calls.push("start");
			supervisor.start();
		},
		stop: () => supervisor.stop(),
		startTrial: async () => {
			const trial = await supervisor.startTrial();
			mkdirSync(`${configFile()}.${process.pid}.tmp`);
			return trial;
		},
	};

	// Act
	const result = await applySettings(blocked, configFile(), {
		fake_backend: { mode: "config-error" },
	});

	// Assert
	expect(result).toEqual({ outcome: "not restored", error: expect.any(Error) });
	expect(calls).toEqual(["start"]);
	await supervisor.stop();
});
