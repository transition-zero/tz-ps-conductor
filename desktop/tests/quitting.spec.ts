import { expect, test } from "@playwright/test";
import { QuitSequence } from "../src/quitting.ts";

function sequence(options: {
	ready?: boolean;
	keepsPage?: boolean;
	install?: (restart: boolean) => Promise<void>;
}) {
	const steps: string[] = [];
	const quitting = new QuitSequence({
		shouldInstall: async () => {
			steps.push("check runs");
			return options.ready ?? false;
		},
		hold: () => {
			steps.push("hold");
			return "1.3.0";
		},
		release: () => steps.push("release"),
		leavePages: async (message) => {
			steps.push(`show ${message}`);
			return !options.keepsPage;
		},
		stopBackend: async () => {
			steps.push("stop backend");
		},
		install: (restart) => {
			steps.push(`install, restart ${restart}`);
			return options.install?.(restart) ?? Promise.resolve();
		},
		offerRefusedDownload: async (version) => {
			steps.push(`offer ${version}`);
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
		steps: ["check runs", "show Quitting Conductor…", "stop backend", "exit"],
	});
});

test("a quit with an update ready installs it without a restart once the backend has stopped", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true });

	// Act
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps).toEqual([
		"check runs",
		"hold",
		"show Installing Conductor 1.3.0…",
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

test("an install macOS refuses offers the held version's download, then quits", async () => {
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
		"offer 1.3.0",
		"exit",
	]);
});

test("while Squirrel.Mac installs, another quit and the last window wait, and its own quit goes through", async () => {
	// Arrange
	const { quitting, steps } = sequence({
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
	expect({ userQuit, lastWindowWaits, squirrelQuit, steps }).toEqual({
		userQuit: false,
		lastWindowWaits: true,
		squirrelQuit: true,
		steps: [
			"check runs",
			"hold",
			"show Installing Conductor 1.3.0…",
			"stop backend",
			"install, restart false",
		],
	});
});

test("a page that keeps itself open cancels the quit before the backend stops, and the next quit tries again", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true, keepsPage: true });

	// Act
	quitting.beforeQuit();
	await settle();
	const quittingAfter = quitting.quitting;
	quitting.beforeQuit();
	await settle();

	// Assert
	expect({ quittingAfter, steps: steps.slice(0, 4) }).toEqual({
		quittingAfter: false,
		steps: [
			"check runs",
			"hold",
			"show Installing Conductor 1.3.0…",
			"release",
		],
	});
	expect(steps.filter((step) => step === "check runs")).toHaveLength(2);
	expect(steps).not.toContain("stop backend");
});

test("moving to Applications stops the backend and installs nothing", async () => {
	// Arrange
	const { quitting, steps } = sequence({ ready: true });

	// Act
	quitting.quitFor("move");
	quitting.beforeQuit();
	await settle();

	// Assert
	expect(steps).toEqual(["show Quitting Conductor…", "stop backend", "exit"]);
});
