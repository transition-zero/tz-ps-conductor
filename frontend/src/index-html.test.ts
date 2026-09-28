import { expect, test, vi } from "vitest";
import html from "../index.html?raw";

const themeScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";

test("the page is dark before first paint when dark is the stored theme", () => {
	// Arrange
	localStorage.setItem("theme", "dark");

	// Act
	new Function(themeScript)();

	// Assert
	expect(document.documentElement).toHaveClass("dark");
});

test("the page is dark before first paint when the system prefers dark", () => {
	// Arrange
	localStorage.setItem("theme", "system");
	vi.spyOn(window, "matchMedia").mockReturnValue({
		matches: true,
	} as MediaQueryList);

	// Act
	new Function(themeScript)();

	// Assert
	expect(document.documentElement).toHaveClass("dark");
	vi.restoreAllMocks();
});

test("the page stays light when light is the stored theme and the system prefers dark", () => {
	// Arrange
	localStorage.setItem("theme", "light");
	vi.spyOn(window, "matchMedia").mockReturnValue({
		matches: true,
	} as MediaQueryList);

	// Act
	new Function(themeScript)();

	// Assert
	expect(document.documentElement).not.toHaveClass("dark");
	vi.restoreAllMocks();
});
