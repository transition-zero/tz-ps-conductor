import { expect, test } from "vitest";
import { renameStorage } from "./rename-storage";

test("after one load the old keys are gone and their values are under the new ones", () => {
	// Arrange
	localStorage.setItem("composer.columns.PyPSA/generators", '["bus"]');
	localStorage.setItem("composer.costs.rate-per-unit.PyPSA/links", '{"a":1}');
	localStorage.setItem("composer.costs.PyPSA/buses", '{"b":2}');
	localStorage.setItem("conductor.costs.PyPSA/buses", '{"b":3}');
	localStorage.setItem("composer.draft.p/n", '{"entries":[]}');

	// Act
	renameStorage();

	// Assert
	expect(localStorage.getItem("conductor.columns.PyPSA/generators")).toBe(
		'["bus"]',
	);
	expect(
		localStorage.getItem("conductor.costs.rate-per-unit.PyPSA/links"),
	).toBe('{"a":1}');
	expect(localStorage.getItem("conductor.costs.PyPSA/buses")).toBe('{"b":3}');
	expect(localStorage.getItem("composer.columns.PyPSA/generators")).toBeNull();
	expect(
		localStorage.getItem("composer.costs.rate-per-unit.PyPSA/links"),
	).toBeNull();
	expect(localStorage.getItem("composer.costs.PyPSA/buses")).toBeNull();
	expect(localStorage.getItem("composer.draft.p/n")).toBe('{"entries":[]}');
});
