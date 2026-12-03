import { expect, test } from "@playwright/test";
import { QuitSequence } from "../src/quitting.ts";

const HELD = {
	version: "1.3.0",
	downloadUrl: "https://github.com/o/r/releases/tag/v1.3.0",
};

function sequence(options: {
	ready?: boolean;
	running?: boolean;
	leavePages?: () => Promise<boolean>;
	install?: (restart: boolean) => Promise<void>;
	offerRefusedDownload?: () => Promise<void>;
}) {
	const steps: string[] = [];
	const quitting = new QuitSequence({
		hold: () => {
			steps.push("hold");
			return options.ready ? HELD : undefined;
		},
		shouldInstall: async () => {
			steps.push("check runs");
			return !options.running;
		},
		release: () => steps.push("release"),
		leavePages: async (message) => {
			steps.push(`show ${message}`);
			return options.leavePages?.() ?? true;
		},
		restorePages: () => steps.push("restore pages"),
		stopBackend: async () => {
			steps.push("stop backend");
		},
		install: (restart) => {
			steps.push(`install, restart ${restart}`);
			return options.install?.(restart) ?? Promise.resolve();
		},
		offerRefusedDownload: async (update) => {
			steps.push(`offer ${update.downloadUrl}`);
			await options.offerRefusedDownload?.();
		},
		showRunInProgress: async (version) => {
			steps.push(`run in progress, ${version}`);
		},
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
	quitting.quitFor("restart");
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps).toContain("install, restart true");
});

test("an install macOS refuses offers the held release page, then quits", async () => {
	// Arrange
	const { quitting, steps } = sequence({
		ready: true,
		install: () => Promise.reject(new Error("Code signature did not pass")),
	});

	// Act
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps.slice(-3)).toEqual([
		"install, restart false",
		`offer ${HELD.downloadUrl}`,
		"exit",
	]);
});

test("while Squirrel.Mac installs, another quit and the last window wait, and its own quit goes through", async () => {
	// Arrange
	const { quitting } = sequence({
		ready: true,
		install: () => new Promise(() => {}),
	});
	quitting.beforeQuit();
	await settle();

	// Act
	const userQuit = quitting.beforeQuit();
	const lastWindowWaits = quitting.quitting;
	quitting.handOver();
	const squirrelQuit = quitting.beforeQuit();

	// Assert
	expect({ userQuit, lastWindowWaits, squirrelQuit }).toEqual({
		userQuit: false,
		lastWindowWaits: true,
		squirrelQuit: true,
	});
});

test("after a refusal, Squirrel.Mac finishing late does not quit the app under screen C", async () => {
	// Arrange
	let close = () => {};
	const { quitting, steps } = sequence({
		ready: true,
		install: () => Promise.reject(new Error("timed out")),
		offerRefusedDownload: () =>
			new Promise<void>((resolve) => {
				close = resolve;
			}),
	});
	quitting.beforeQuit();
	await settle();

	// Act
	quitting.handOver();
	const lateQuit = quitting.beforeQuit();
	close();
	await settle();

	// Assert
	expect({
		lateQuit,
		last: steps.at(-1),
		after: quitting.beforeQuit(),
	}).toEqual({
		lateQuit: false,
		last: "exit",
		after: true,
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
			"hold",
			"show Installing Conductor 1.3.0…",
			"release",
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
			"restore pages",
			"release",
		],
		last: "exit",
	});
});

test("a Restart to Install that finds a run queued since the menu's check keeps the app and its backend running", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true, running: true });

	// Act
	quitting.quitFor("restart");
	quitting.beforeQuit();
	await settle();

	// Assert
	expect({ quitting: quitting.quitting, steps }).toEqual({
		quitting: false,
		steps: [
			"hold",
			"show Installing Conductor 1.3.0…",
			"check runs",
			"restore pages",
			"release",
			"run in progress, 1.3.0",
		],
	});
});

test("a quit that finds a run queued since stops the backend and installs nothing", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true, running: true });

	// Act
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps.slice(3)).toEqual(["release", "stop backend", "exit"]);
});

test("a quit marked as a move stops the backend and installs nothing", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true });

	// Act
	quitting.quitFor("move");
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps).toEqual(["show Quitting Conductor…", "stop backend", "exit"]);
});
