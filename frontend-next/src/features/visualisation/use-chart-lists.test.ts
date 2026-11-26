import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
	vi.restoreAllMocks();
});

test("where the browser blocks storage, an edit and a rename still go through", async () => {
	// Arrange
	vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
		throw new DOMException("Blocked", "SecurityError");
	});
	vi.resetModules();
	const { moveChartList, updateChart, useChartLists } = await import(
		"@/features/visualisation/use-chart-lists"
	);
	const owner = { project: "gb", name: "zonal", framework: "pypsa" };

	// Act
	updateChart(owner, "installed-capacity", { type: "bar" });
	moveChartList("gb", "zonal", "renamed");

	// Assert
	expect(
		useChartLists
			.getState()
			.lists.gb?.renamed?.find(({ id }) => id === "installed-capacity")?.type,
	).toBe("bar");
});
