import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { Preferences } from "../src/preferences.ts";
import {
	isUserpilotUrl,
	NO_USERPILOT_VARIABLE,
	ProductTips,
	readUserpilotToken,
	type StartStage,
} from "../src/product-tips.ts";
import {
	BackendCrashedError,
	BackendStartError,
	RootInUseError,
} from "../src/supervisor.ts";

const TOKEN = "NX-test";
const SCRIPT = "https://js.userpilot.io/sdk/latest.js";
const SOCKET = "wss://analytex.userpilot.io/socket";

function tips(
	token: string | undefined,
	choices: { productTips: boolean; lastStartFailure?: StartStage },
) {
	const heard: (string | undefined)[] = [];
	const productTips = new ProductTips(
		token,
		{ lastStartFailure: undefined, ...choices },
		(next) => heard.push(next),
	);
	return { productTips, heard };
}

test("gives no token, and keeps Userpilot out, while the setting is off", () => {
	// Arrange
	const { productTips } = tips(TOKEN, { productTips: false });

	// Act
	const allowed = productTips.allows(SCRIPT);

	// Assert
	expect(productTips.token).toBeUndefined();
	expect(allowed).toBe(false);
});

test("turning on gives the token, and lets Userpilot through", () => {
	// Arrange
	const { productTips, heard } = tips(TOKEN, { productTips: false });

	// Act
	productTips.choose(true);

	// Assert
	expect(productTips.token).toBe(TOKEN);
	expect(productTips.allows(SOCKET)).toBe(true);
	expect(heard).toEqual([TOKEN]);
});

test("turning off in Settings withdraws the token and blocks Userpilot", () => {
	// Arrange
	const { productTips, heard } = tips(TOKEN, {
		productTips: true,
	});

	// Act
	productTips.choose(false);

	// Assert
	expect(heard).toEqual([undefined]);
	expect(productTips.allows(SOCKET)).toBe(false);
});

test("stopping blocks Userpilot for the session without reloading the page", () => {
	// Arrange
	const { productTips, heard } = tips(TOKEN, {
		productTips: true,
	});

	// Act
	productTips.stop();

	// Assert
	expect(productTips.token).toBeUndefined();
	expect(productTips.allows(SOCKET)).toBe(false);
	expect(productTips.isOn).toBe(true);
	expect(heard).toEqual([]);
});

test("a build with no token blocks Userpilot", () => {
	// Arrange
	const { productTips } = tips(undefined, {
		productTips: true,
	});

	// Act
	const allowed = [SCRIPT, SOCKET].map((url) => productTips.allows(url));

	// Assert
	expect(productTips.hasToken).toBe(false);
	expect(productTips.token).toBeUndefined();
	expect(allowed).toEqual([false, false]);
});

test("lets every other host through", () => {
	// Arrange
	const { productTips } = tips(undefined, {
		productTips: false,
	});

	// Act
	const allowed = [
		"http://127.0.0.1:8765/api/projects",
		"https://notuserpilot.io/x",
		"https://userpilot.io.example.com/x",
	].map((url) => productTips.allows(url));

	// Assert
	expect(allowed).toEqual([true, true, true]);
	expect(isUserpilotUrl("https://userpilot.io/")).toBe(true);
});

test.describe("a start that failed", () => {
	let scratch: string;

	test.beforeEach(() => {
		scratch = mkdtempSync(path.join(tmpdir(), "desktop-start-failure-"));
	});

	test.afterEach(() => {
		rmSync(scratch, { recursive: true, force: true });
	});

	const launch = (preferences: Preferences) =>
		new ProductTips(TOKEN, preferences, () => {});

	test("is given once to the page of the next start that succeeds", () => {
		// Arrange
		const file = path.join(scratch, "preferences.json");
		launch(new Preferences(file, "1.2.0")).startFailed(
			new BackendCrashedError("stopped 3 times in a row", false),
		);
		const next = launch(new Preferences(file, "1.2.0"));
		const beforeReady = next.takeStartFailure();

		// Act
		next.startSucceeded();
		const taken = [next.takeStartFailure(), next.takeStartFailure()];

		// Assert
		expect(beforeReady).toBeUndefined();
		expect(taken).toEqual(["backend_exit", undefined]);
		expect(new Preferences(file, "1.2.0").lastStartFailure).toBeUndefined();
	});

	test("names the stage it failed at", () => {
		// Arrange
		const failures = [
			new BackendCrashedError("killed for not listening", true),
			new BackendCrashedError("exited", false),
			new BackendStartError("refused its config", { code: 2, signal: null }),
			new BackendStartError("could not spawn"),
			new Error("anything else"),
		];

		// Act
		const stages = failures.map((error) => {
			const { productTips } = tips(TOKEN, { productTips: true });
			productTips.startFailed(error);
			productTips.startSucceeded();
			return productTips.takeStartFailure();
		});

		// Assert
		expect(stages).toEqual([
			"backend_timeout",
			"backend_exit",
			"backend_exit",
			"other",
			"other",
		]);
	});

	test("is not recorded when another Conductor holds the data folder", () => {
		// Arrange
		const { productTips } = tips(TOKEN, { productTips: true });

		// Act
		productTips.startFailed(new RootInUseError("held"));
		productTips.startSucceeded();

		// Assert
		expect(productTips.takeStartFailure()).toBeUndefined();
	});
});

test.describe("the token stamped into package.json", () => {
	let scratch: string;

	test.beforeEach(() => {
		scratch = mkdtempSync(path.join(tmpdir(), "desktop-product-tips-"));
	});

	test.afterEach(() => {
		rmSync(scratch, { recursive: true, force: true });
	});

	test("is read when present and not empty", () => {
		// Arrange
		const write = (body: object) =>
			writeFileSync(path.join(scratch, "package.json"), JSON.stringify(body));

		// Act
		write({ userpilotToken: TOKEN });
		const stamped = readUserpilotToken(scratch);
		write({ userpilotToken: "" });
		const empty = readUserpilotToken(scratch);
		write({ name: "tz-ps-composer-desktop" });
		const absent = readUserpilotToken(scratch);

		// Assert
		expect([stamped, empty, absent]).toEqual([TOKEN, undefined, undefined]);
	});

	test("is withheld when the build is told to carry none", () => {
		// Arrange
		writeFileSync(
			path.join(scratch, "package.json"),
			JSON.stringify({ userpilotToken: TOKEN }),
		);

		// Act
		const withheld = readUserpilotToken(scratch, {
			[NO_USERPILOT_VARIABLE]: "1",
		});
		const unset = readUserpilotToken(scratch, {});

		// Assert
		expect([withheld, unset]).toEqual([undefined, TOKEN]);
	});
});
