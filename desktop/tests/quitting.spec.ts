import { expect, test } from "@playwright/test";
import { QuitSequence } from "../src/quitting.ts";
import { type InstallCheck, InstallFailed } from "../src/updates.ts";

const HELD = {
	version: "1.3.0",
	downloadUrl: "https://github.com/o/r/releases/tag/v1.3.0",
};

function sequence(options: {
	ready?: boolean;
	check?: () => Promise<InstallCheck>;
	leavePages?: () => Promise<boolean>;
	install?: (restart: boolean) => Promise<void>;
	showInstallFailed?: () => Promise<void>;
	stopBackend?: () => Promise<void>;
	installAnyway?: boolean;
}) {
	const steps: string[] = [];
	const quitting = new QuitSequence({
		hold: () => {
			steps.push("hold");
			return options.ready ? HELD : undefined;
		},
		checkInstall: async () => {
			steps.push("check runs");
			return (await options.check?.()) ?? "install";
		},
		release: () => steps.push("release"),
		leavePages: async (message) => {
			steps.push(`show ${message}`);
			return options.leavePages?.() ?? true;
		},
		showStatus: (message) => steps.push(`show ${message}`),
		// main.ts opens a window here only once the quit is called off.
		restorePages: () =>
			steps.push(
				quitting.quitting ? "restore pages while quitting" : "restore pages",
			),
		stopBackend: async () => {
			steps.push("stop backend");
			await options.stopBackend?.();
		},
		install: (restart) => {
			steps.push(`install, restart ${restart}`);
			return options.install?.(restart) ?? Promise.resolve();
		},
		showInstallFailed: async (update, failure) => {
			steps.push(`${failure}, offer ${update.downloadUrl}`);
			await options.showInstallFailed?.();
		},
		showRunInProgress: async (version) => {
			steps.push(`running, ${version}`);
		},
		askInstallAnyway: async (version) => {
			steps.push(`ask, ${version}`);
			return options.installAnyway ?? false;
		},
		relaunch: () => steps.push("relaunch"),
		exit: () => steps.push("exit"),
		log: () => {},
	});
	return { quitting, steps };
}

async function settle(): Promise<void> {
	await new Promise((resolve) => setImmediate(resolve));
}

test("a quit with nothing to install stops the backend, then lets Electron quit", async () => {
	// Arrange
	const { quitting, steps } = sequence({});

	// Act
	const first = quitting.beforeQuit();
	await settle();
	const last = quitting.beforeQuit();

	// Assert
	expect({ first, last, steps }).toEqual({
		first: false,
		last: true,
		steps: ["hold", "show Quitting Conductor…", "stop backend", "exit"],
	});
});

test("a quit with an update ready counts the runs after the pages leave, and installs without a restart once the backend has stopped", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true });

	// Act
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps).toEqual([
		"hold",
		"show Installing Conductor 1.3.0…",
		"check runs",
		"stop backend",
		"install, restart false",
		"exit",
	]);
});

test("Restart to Install installs with a restart", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true });

	// Act
	quitting.restartAfterQuit();
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps).toContain("install, restart true");
});

test("a quit while Squirrel.Mac installs goes through", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		install: () => new Promise(() => {}),
	});
	quitting.beforeQuit();
	await settle();
	const installing = [...steps];

	// Act
	const userQuit = quitting.beforeQuit();

	// Assert
	expect({
		last: installing.at(-1),
		exited: installing.includes("exit"),
		userQuit,
	}).toEqual({
		last: "install, restart false",
		exited: false,
		userQuit: true,
	});
});

test("an install macOS refuses says Quitting, offers the held release page, then quits", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		install: () =>
			Promise.reject(
				new InstallFailed("Code signature did not pass", "refused"),
			),
	});

	// Act
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps.slice(-4)).toEqual([
		"install, restart false",
		"show Quitting Conductor…",
		`refused, offer ${HELD.downloadUrl}`,
		"exit",
	]);
});

test("the runs are counted only once the pages have left", async () => {
	// Arrange
	let left = (_: boolean) => {};
	const { quitting, steps } = sequence({
		ready: true,
		leavePages: () =>
			new Promise<boolean>((resolve) => {
				left = resolve;
			}),
	});
	quitting.beforeQuit();
	await settle();
	const whileLeaving = steps.includes("check runs");

	// Act
	left(true);
	await settle();

	// Assert
	expect({ whileLeaving, afterLeaving: steps.includes("check runs") }).toEqual({
		whileLeaving: false,
		afterLeaving: true,
	});
});

test("an install that times out says so on screen C, and beforeQuit lets a quit through while screen C is open", async () => {
	// Arrange
	let close = () => {};
	const { quitting, steps } = sequence({
		ready: true,
		install: () => Promise.reject(new InstallFailed("too slow", "timed-out")),
		showInstallFailed: () =>
			new Promise<void>((resolve) => {
				close = resolve;
			}),
	});
	quitting.beforeQuit();
	await settle();

	// Act
	const lateQuit = quitting.beforeQuit();
	close();
	await settle();

	// Assert
	expect({ lateQuit, steps: steps.slice(-2) }).toEqual({
		lateQuit: true,
		steps: [`timed-out, offer ${HELD.downloadUrl}`, "exit"],
	});
});

test("a page that keeps itself open cancels the quit before the backend stops, and the next quit tries again", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		leavePages: async () => false,
	});

	// Act
	quitting.beforeQuit();
	await settle();
	const quittingAfter = quitting.quitting;
	quitting.beforeQuit();
	await settle();

	// Assert
	expect({ quittingAfter, steps }).toEqual({
		quittingAfter: false,
		steps: [
			"hold",
			"show Installing Conductor 1.3.0…",
			"release",
			"restore pages",
			"hold",
			"show Installing Conductor 1.3.0…",
			"release",
			"restore pages",
		],
	});
});

test("a step that fails while the quit is prepared calls it off, and the next quit tries again", async () => {
	// Arrange
	let fail = true;
	const { quitting, steps } = sequence({
		ready: true,
		leavePages: async () => {
			if (fail) {
				throw new Error("Object has been destroyed");
			}
			return true;
		},
	});

	// Act
	quitting.beforeQuit();
	await settle();
	const quittingAfter = quitting.quitting;
	fail = false;
	quitting.beforeQuit();
	await settle();

	// Assert
	expect({
		quittingAfter,
		steps: steps.slice(0, 4),
		last: steps.at(-1),
	}).toEqual({
		quittingAfter: false,
		steps: [
			"hold",
			"show Installing Conductor 1.3.0…",
			"release",
			"restore pages",
		],
		last: "exit",
	});
});

test("a Restart to Install whose last run check finds a run is called off, and restores the pages only after that", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		check: async () => "running",
	});

	// Act
	quitting.restartAfterQuit();
	quitting.beforeQuit();
	await settle();

	// Assert
	expect({ quitting: quitting.quitting, steps }).toEqual({
		quitting: false,
		steps: [
			"hold",
			"show Installing Conductor 1.3.0…",
			"check runs",
			"release",
			"restore pages",
			"running, 1.3.0",
		],
	});
});

for (const installAnyway of [true, false]) {
	test(`a Restart to Install whose runs cannot be counted asks, and ${installAnyway ? "Install anyway restarts" : "Cancel calls it off"}`, async () => {
		// Arrange
		const { quitting, steps } = sequence({
			ready: true,
			check: async () => "unchecked",
			installAnyway,
		});

		// Act
		quitting.restartAfterQuit();
		quitting.beforeQuit();
		await settle();

		// Assert
		expect(steps.slice(2)).toEqual(
			installAnyway
				? [
						"check runs",
						"ask, 1.3.0",
						"stop backend",
						"install, restart true",
						"exit",
					]
				: ["check runs", "ask, 1.3.0", "release", "restore pages"],
		);
	});
}

test("a Restart to Install counts the runs inside the quit, so a second quit request meanwhile, such as the last window closing, keeps the restart", async () => {
	// Arrange
	let answer = (_check: InstallCheck) => {};
	const { quitting, steps } = sequence({
		ready: true,
		check: () =>
			new Promise((resolve) => {
				answer = resolve;
			}),
	});
	quitting.restartAfterQuit();
	quitting.beforeQuit();
	await settle();

	// Act
	quitting.beforeQuit();
	answer("install");
	await settle();

	// Assert
	expect({
		holds: steps.filter((step) => step === "hold").length,
		install: steps.filter((step) => step.startsWith("install")),
	}).toEqual({ holds: 1, install: ["install, restart true"] });
});

test("a quit whose last run check finds a run, or cannot count them, says Quitting and installs nothing", async () => {
	// Arrange
	const running = sequence({ ready: true, check: async () => "running" });
	const unchecked = sequence({ ready: true, check: async () => "unchecked" });

	// Act
	running.quitting.beforeQuit();
	unchecked.quitting.beforeQuit();
	await settle();

	// Assert
	const after = ["release", "show Quitting Conductor…", "stop backend", "exit"];
	expect({
		running: running.steps.slice(3),
		unchecked: unchecked.steps.slice(3),
	}).toEqual({ running: after, unchecked: after });
});

test("Restart to Install is refused while a plain quit is under way, which then installs nothing without a restart", async () => {
	// Arrange
	let answer = (_check: InstallCheck) => {};
	const { quitting, steps } = sequence({
		ready: true,
		check: () =>
			new Promise((resolve) => {
				answer = resolve;
			}),
	});
	quitting.beforeQuit();
	await settle();

	// Act
	const during = quitting.restartAfterQuit();
	answer("running");
	await settle();
	const install = steps.filter((step) => step.startsWith("install"));

	// Assert
	expect({ during, install }).toEqual({ during: false, install: [] });
});

test("Restart to Install is accepted again once a quit is called off", async () => {
	// Arrange
	const { quitting } = sequence({ ready: true, leavePages: async () => false });
	quitting.beforeQuit();
	await settle();

	// Act
	const after = quitting.restartAfterQuit();

	// Assert
	expect(after).toBe(true);
});

test("a Restart to Install whose install fails shows why, then relaunches the version that was running", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		install: () =>
			Promise.reject(
				new InstallFailed("Code signature did not pass", "refused"),
			),
	});

	// Act
	quitting.restartAfterQuit();
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps.slice(-4)).toEqual([
		"show Quitting Conductor…",
		`refused, offer ${HELD.downloadUrl}`,
		"relaunch",
		"exit",
	]);
});

test("a Restart to Install relaunches even when screen C's action fails", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		install: () =>
			Promise.reject(
				new InstallFailed("Code signature did not pass", "refused"),
			),
		showInstallFailed: () =>
			Promise.reject(new Error("Failed to open: no handler")),
	});

	// Act
	quitting.restartAfterQuit();
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps.slice(-2)).toEqual(["relaunch", "exit"]);
});

test("the install waits until the backend has stopped", async () => {
	// Arrange
	let stopped = () => {};
	const { quitting, steps } = sequence({
		ready: true,
		stopBackend: () =>
			new Promise<void>((resolve) => {
				stopped = resolve;
			}),
	});
	quitting.beforeQuit();
	await settle();
	const whileStopping = steps.at(-1);

	// Act
	stopped();
	await settle();

	// Assert
	expect({ whileStopping, after: steps.slice(-2) }).toEqual({
		whileStopping: "stop backend",
		after: ["install, restart false", "exit"],
	});
});
