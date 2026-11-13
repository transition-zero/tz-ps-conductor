import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	isUserpilotUrl,
	NO_USERPILOT_VARIABLE,
	ProductTips,
	readUserpilotToken,
} from "../src/product-tips.ts";

const TOKEN = "NX-test";
const SCRIPT = "https://js.userpilot.io/sdk/latest.js";
const SOCKET = "wss://analytex.userpilot.io/socket";

function tips(
	token: string | undefined,
	choices: { productTips: boolean; productTipsNoticeShown: boolean },
) {
	const heard: (string | undefined)[] = [];
	const productTips = new ProductTips(token, choices, (next) =>
		heard.push(next),
	);
	return { productTips, heard, choices };
}

test("gives no token until the notice is dismissed", () => {
	// Arrange
	const { productTips } = tips(TOKEN, {
		productTips: true,
		productTipsNoticeShown: false,
	});

	// Act
	const before = [productTips.token, productTips.needsNotice];

	// Assert
	expect(before).toEqual([undefined, true]);
	expect(productTips.allows(SCRIPT)).toBe(false);
});

test("gives the token, and lets Userpilot through, once the notice is dismissed", () => {
	// Arrange
	const { productTips, heard, choices } = tips(TOKEN, {
		productTips: true,
		productTipsNoticeShown: false,
	});

	// Act
	productTips.dismissNotice(false);

	// Assert
	expect(productTips.token).toBe(TOKEN);
	expect(productTips.allows(SOCKET)).toBe(true);
	expect(heard).toEqual([TOKEN]);
	expect(choices.productTipsNoticeShown).toBe(true);
});

test("turning off from the notice keeps Userpilot out", () => {
	// Arrange
	const { productTips, heard, choices } = tips(TOKEN, {
		productTips: true,
		productTipsNoticeShown: false,
	});

	// Act
	productTips.dismissNotice(true);

	// Assert
	expect(productTips.token).toBeUndefined();
	expect(productTips.needsNotice).toBe(false);
	expect(productTips.allows(SCRIPT)).toBe(false);
	expect(heard).toEqual([]);
	expect(choices).toEqual({
		productTips: false,
		productTipsNoticeShown: true,
	});
});

test("turning off in Settings withdraws the token and blocks Userpilot", () => {
	// Arrange
	const { productTips, heard } = tips(TOKEN, {
		productTips: true,
		productTipsNoticeShown: true,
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
		productTipsNoticeShown: true,
	});

	// Act
	productTips.stop();

	// Assert
	expect(productTips.token).toBeUndefined();
	expect(productTips.allows(SOCKET)).toBe(false);
	expect(productTips.isOn).toBe(true);
	expect(heard).toEqual([]);
});

test("a choice in Settings stands in for the notice", () => {
	// Arrange
	const { productTips, heard } = tips(TOKEN, {
		productTips: false,
		productTipsNoticeShown: false,
	});

	// Act
	productTips.choose(true);

	// Assert
	expect(productTips.needsNotice).toBe(false);
	expect(heard).toEqual([TOKEN]);
});

test("a build with no token shows no notice and blocks Userpilot", () => {
	// Arrange
	const { productTips } = tips(undefined, {
		productTips: true,
		productTipsNoticeShown: true,
	});

	// Act
	const allowed = [SCRIPT, SOCKET].map((url) => productTips.allows(url));

	// Assert
	expect(productTips.needsNotice).toBe(false);
	expect(productTips.token).toBeUndefined();
	expect(allowed).toEqual([false, false]);
});

test("lets every other host through", () => {
	// Arrange
	const { productTips } = tips(undefined, {
		productTips: false,
		productTipsNoticeShown: false,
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
