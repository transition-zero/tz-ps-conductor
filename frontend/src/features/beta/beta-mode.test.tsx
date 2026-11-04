import { expect, test } from "vitest";
import { act, renderWithQuery, screen } from "#/test/render";
import { isBetaOn, turnBetaModeOn, useIsBetaOn } from "./beta-mode";

function BetaPart() {
	return useIsBetaOn("workflows") ? <p>Beta part</p> : null;
}

test("a browser that holds no beta value has beta mode off", () => {
	// Arrange
	localStorage.clear();

	// Act
	const before = isBetaOn("workflows");
	turnBetaModeOn();

	// Assert
	expect(before).toBe(false);
	expect(isBetaOn("workflows")).toBe(true);
});

test("a gated part shows as soon as beta mode turns on, with no reload", () => {
	// Arrange
	renderWithQuery(<BetaPart />);
	expect(screen.queryByText("Beta part")).not.toBeInTheDocument();

	// Act
	act(() => turnBetaModeOn());

	// Assert
	expect(screen.getByText("Beta part")).toBeInTheDocument();
});

test("a gated part follows beta mode turned on in another tab", () => {
	// Arrange
	renderWithQuery(<BetaPart />);
	expect(screen.queryByText("Beta part")).not.toBeInTheDocument();

	// Act
	act(() => {
		localStorage.setItem("composer.beta", "on");
		window.dispatchEvent(
			new StorageEvent("storage", { key: "composer.beta", newValue: "on" }),
		);
	});

	// Assert
	expect(screen.getByText("Beta part")).toBeInTheDocument();
});
