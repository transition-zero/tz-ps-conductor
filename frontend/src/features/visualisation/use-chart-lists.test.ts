import { afterEach, expect, onTestFinished, test, vi } from "vitest";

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

test("a card saved on Automatic opens on As modelled", async () => {
	// Arrange
	localStorage.setItem(
		"conductor:chart-lists",
		JSON.stringify({
			state: {
				lists: {
					gb: { zonal: [{ id: "demand", resolution: "automatic" }] },
				},
			},
			version: 1,
		}),
	);
	onTestFinished(() => localStorage.removeItem("conductor:chart-lists"));
	vi.resetModules();

	// Act
	const { useChartLists } = await import(
		"@/features/visualisation/use-chart-lists"
	);

	// Assert
	expect(useChartLists.getState().lists.gb?.zonal?.[0]?.resolution).toBe(
		"as-modelled",
	);
});

test("a card saved before filters opens with none", async () => {
	// Arrange
	localStorage.setItem(
		"conductor:chart-lists",
		JSON.stringify({
			state: { lists: { gb: { zonal: [{ id: "demand" }] } } },
			version: 2,
		}),
	);
	onTestFinished(() => localStorage.removeItem("conductor:chart-lists"));
	vi.resetModules();

	// Act
	const { useChartLists } = await import(
		"@/features/visualisation/use-chart-lists"
	);

	// Assert
	expect(useChartLists.getState().lists.gb?.zonal?.[0]?.filter).toEqual({
		match: "all",
		conditions: [],
	});
});

const OWNER = { project: "gb", name: "zonal", framework: "pypsa" };
const SOLAR = {
	match: "any" as const,
	conditions: [
		{ id: "row", key: "carrier", operator: "in" as const, values: ["solar"] },
	],
};

async function filteredCard() {
	onTestFinished(() => localStorage.removeItem("conductor:chart-lists"));
	vi.resetModules();
	const lists = await import("@/features/visualisation/use-chart-lists");
	lists.updateChart(OWNER, "installed-capacity", {
		aggregate: "mean",
		filter: SOLAR,
	});
	const card = (index: number) =>
		lists.useChartLists
			.getState()
			.lists.gb?.zonal?.filter(({ preset }) => preset === "installed-capacity")[
			index
		];
	return { ...lists, card };
}

test("Duplicate copies a card's filter", async () => {
	// Arrange
	const { duplicateChart, useChartLists } = await filteredCard();

	// Act
	duplicateChart(OWNER, "installed-capacity");

	// Assert
	const zonal = useChartLists.getState().lists.gb?.zonal ?? [];
	const index = zonal.findIndex(({ id }) => id === "installed-capacity");
	expect(zonal[index + 1]?.filter).toEqual(SOLAR);
});

test("Reset to preset clears a card's filter", async () => {
	// Arrange
	const { resetChart, card } = await filteredCard();

	// Act
	resetChart(OWNER, "installed-capacity");

	// Assert
	expect(card(0)?.filter).toEqual({ match: "all", conditions: [] });
});

test("a change of component type clears a card's filter, and other changes keep it", async () => {
	// Arrange
	const { updateChart, card } = await filteredCard();

	// Act
	updateChart(OWNER, "installed-capacity", { type: "bar" });
	const kept = card(0)?.filter;
	updateChart(OWNER, "installed-capacity", { componentType: "StorageUnit" });

	// Assert
	expect(kept).toEqual(SOLAR);
	expect(card(0)?.filter).toEqual({ match: "all", conditions: [] });
});

test("a blank card's filter cannot be changed in place", async () => {
	// Arrange
	const { addChart, useChartLists } = await filteredCard();
	const id = addChart(OWNER);
	const blank = useChartLists
		.getState()
		.lists.gb?.zonal?.find((chart) => chart.id === id);

	// Act
	const change = () =>
		(blank?.filter.conditions as unknown[] | undefined)?.push(SOLAR);

	// Assert
	expect(change).toThrow(TypeError);
});

test("Reset to preset on an earlier version leaves a card with rows as it is", async () => {
	// Arrange
	const { resetChart, card } = await filteredCard();
	const before = card(0);

	// Act
	resetChart(OWNER, "installed-capacity", true);

	// Assert
	expect(card(0)).toEqual(before);
});

test("a change from an earlier version leaves the saved filter and clears none", async () => {
	// Arrange
	const { updateChart, card } = await filteredCard();

	// Act
	updateChart(
		OWNER,
		"installed-capacity",
		{ type: "bar", filter: { match: "all", conditions: [] } },
		true,
	);

	// Assert
	expect(card(0)?.type).toBe("bar");
	expect(card(0)?.filter).toEqual(SOLAR);
});

test("a change of component type from an earlier version leaves a card with rows as it is", async () => {
	// Arrange
	const { updateChart, card } = await filteredCard();
	const before = card(0);

	// Act
	updateChart(
		OWNER,
		"installed-capacity",
		{ componentType: "StorageUnit", type: "bar" },
		true,
	);

	// Assert
	expect(card(0)).toEqual(before);
});

test("a save leaves another card's settings as they were", async () => {
	// Arrange
	const { updateChart, useChartLists } = await filteredCard();
	const demand = () =>
		useChartLists.getState().lists.gb?.zonal?.find(({ id }) => id === "demand");
	const before = demand();

	// Act
	updateChart(OWNER, "installed-capacity", { type: "bar" });

	// Assert
	expect(demand()).toBe(before);
});

test("a save keeps a change another tab stored", async () => {
	// Arrange
	const { updateChart, card } = await filteredCard();
	const stored = JSON.parse(
		localStorage.getItem("conductor:chart-lists") ?? "",
	);
	stored.state.lists.gb.zonal.find(
		({ id }: { id: string }) => id === "installed-capacity",
	).aggregate = "max";
	localStorage.setItem("conductor:chart-lists", JSON.stringify(stored));

	// Act
	updateChart(OWNER, "installed-capacity", { type: "bar" });

	// Assert
	expect([card(0)?.aggregate, card(0)?.type]).toEqual(["max", "bar"]);
});
