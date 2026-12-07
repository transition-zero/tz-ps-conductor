import { expect, test } from "@playwright/test";
import { windowBounds } from "../src/window-bounds.ts";

const laptop = { x: 0, y: 25, width: 1512, height: 920 };
const external = { x: 1512, y: 0, width: 2560, height: 1415 };

test("opens at 1440 × 900 when nothing is saved", () => {
	// Act
	const bounds = windowBounds(undefined, [laptop], laptop);

	// Assert
	expect(bounds).toEqual({ width: 1440, height: 900 });
});

test("fits the default to a smaller screen, never below 960 × 600", () => {
	// Arrange
	const small = { x: 0, y: 0, width: 1280, height: 500 };

	// Act
	const bounds = windowBounds(undefined, [small], small);

	// Assert
	expect(bounds).toEqual({ width: 1280, height: 600 });
});

test("restores saved bounds on a second display", () => {
	// Arrange
	const saved = { x: 1700, y: 100, width: 1800, height: 1100 };

	// Act
	const bounds = windowBounds(saved, [laptop, external], laptop);

	// Assert
	expect(bounds).toEqual(saved);
});

test("falls back to the default when the saved bounds are off every display", () => {
	// Arrange
	const saved = { x: 1700, y: 100, width: 1800, height: 1100 };

	// Act
	const bounds = windowBounds(saved, [laptop], laptop);

	// Assert
	expect(bounds).toEqual({ width: 1440, height: 900 });
});

test("clamps saved bounds to the minimum size", () => {
	// Arrange
	const saved = { x: 10, y: 40, width: 500, height: 300 };

	// Act
	const bounds = windowBounds(saved, [laptop], laptop);

	// Assert
	expect(bounds).toEqual({ x: 10, y: 40, width: 960, height: 600 });
});
