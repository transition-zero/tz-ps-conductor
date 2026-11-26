import axe from "axe-core";
import { expect, test } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	type ChartType,
} from "@/components/chart";
import { stubPlotRect } from "@/components/chart/testing";
import {
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	within,
} from "@/test/render";

const WIDTH = 600;
const HEIGHT = 280;
// A column chart's plot runs from 48px to 588px, so with three positions each is
// 180px wide.
const COLUMN_CENTRES = [138, 318, 498];

const HOURS = {
	kind: "time",
	snapshots: [
		{ index: 0, label: "00:00" },
		{ index: 1, label: "01:00" },
		{ index: 2, label: "02:00" },
	],
} as const;

const WIND: ChartEntry = {
	label: "Wind",
	colour: "#3b6fd6",
	values: [4000, 5000, 6000],
	negative: [0, 0, 0],
};
const GAS: ChartEntry = {
	label: "Gas",
	colour: "#e8833a",
	values: [1000, 500, 0],
	negative: [0, 0, 0],
};
const SOLAR: ChartEntry = {
	label: "Solar",
	colour: "#e6c229",
	values: [0, 2000, 3000],
	negative: [0, 0, 0],
};
const STORAGE: ChartEntry = {
	label: "Storage",
	colour: "#2bb39a",
	values: [300, 0, 200],
	negative: [-500, -800, 0],
};

function renderChart(props: Partial<ChartProps> & { type: ChartType }) {
	stubPlotRect(WIDTH, HEIGHT);
	return render(
		<Chart
			title="Dispatch"
			entries={[WIND, GAS, SOLAR]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			{...props}
		/>,
	);
}

function plot() {
	return screen.getByRole("img", { name: "Dispatch" });
}

function rectsOf(colour: string) {
	return [...plot().querySelectorAll(`rect[fill="${colour}"]`)];
}

function pointAt(clientX: number) {
	fireEvent.pointerMove(plot(), { clientX, clientY: 120 });
}

function legendEntry(name: string) {
	return screen.getByRole("button", { name });
}

function readoutRows() {
	return within(screen.getByRole("status"))
		.queryAllByRole("listitem")
		.map((row) => row.textContent);
}

test("the legend lists each entry largest first, each shown", () => {
	// Act
	renderChart({ type: "column" });

	// Assert
	const entries = screen
		.getAllByRole("button")
		.map((button) => [button.textContent, button.getAttribute("aria-pressed")]);
	expect(entries).toEqual([
		["Wind", "true"],
		["Solar", "true"],
		["Gas", "true"],
	]);
});

test("a chart with one entry has no legend", () => {
	// Act
	renderChart({ type: "column", entries: [WIND] });

	// Assert
	expect(screen.queryAllByRole("button")).toEqual([]);
});

test("a click hides an entry's marks and Show all brings them back", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "false");
	expect(rectsOf(GAS.colour)).toHaveLength(0);
	expect(rectsOf(WIND.colour)).toHaveLength(3);
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);

	// Act
	await user.click(screen.getByRole("button", { name: "Show all" }));

	// Assert
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "true");
	expect(rectsOf(GAS.colour)).toHaveLength(3);
	expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
});

test("a second click shows a hidden entry again", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.click(legendEntry("Gas"));

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "true");
	expect(rectsOf(GAS.colour)).toHaveLength(3);
});

test("an option-click leaves only that entry", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });

	// Act
	await user.keyboard("{Alt>}");
	await user.click(legendEntry("Solar"));
	await user.keyboard("{/Alt}");

	// Assert
	expect(legendEntry("Solar")).toHaveAttribute("aria-pressed", "true");
	expect(legendEntry("Wind")).toHaveAttribute("aria-pressed", "false");
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "false");
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);
	expect(rectsOf(WIND.colour)).toHaveLength(0);
});

test("hiding an entry keeps the others' colours and stacking order", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "stacked-column" });
	const top = (colour: string) => Number(rectsOf(colour)[2]?.getAttribute("y"));
	const bottom = (colour: string) => {
		const rect = rectsOf(colour)[2];
		return (
			Number(rect?.getAttribute("y")) + Number(rect?.getAttribute("height"))
		);
	};

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	expect(rectsOf(WIND.colour)).toHaveLength(3);
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);
	expect(bottom(SOLAR.colour)).toBeCloseTo(top(WIND.colour));
});

test("a pie's legend gives each entry's share", () => {
	// Act
	renderChart({ type: "pie", entries: [WIND, GAS] });

	// Assert
	expect(screen.getByRole("button", { name: /^Wind/ })).toHaveTextContent(
		"Wind90.9%",
	);
	expect(screen.getByRole("button", { name: /^Gas/ })).toHaveTextContent(
		"Gas9.1%",
	);
});

const MANY: ChartEntry[] = Array.from({ length: 14 }, (_, index) => ({
	label: `Unit ${index + 1}`,
	colour: `#0000${(index + 16).toString(16)}`,
	values: [0, index < 12 ? (index + 1) * 100 : 0, 0],
	negative: [0, 0, 0],
}));

test("a pointer over a position shows its readout, largest first", () => {
	// Arrange
	renderChart({ type: "stacked-column", entries: MANY });

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	const readout = screen.getByRole("status");
	expect(readout).toHaveAttribute("aria-live", "polite");
	expect(within(readout).getByText("01:00")).toBeInTheDocument();
	expect(readoutRows()).toEqual([
		"Unit 121,200MW",
		"Unit 111,100MW",
		"Unit 101,000MW",
		"Unit 9900MW",
		"Unit 8800MW",
		"Unit 7700MW",
		"Unit 6600MW",
		"Unit 5500MW",
		"Unit 4400MW",
		"Unit 3300MW",
	]);
	expect(within(readout).getByText("+ 2 more")).toBeInTheDocument();
	expect(within(readout).getByText("2 more at 0")).toBeInTheDocument();
	expect(within(readout).getByText("Total").parentElement).toHaveTextContent(
		"Total7,800MW",
	);
});

test("a readout leaves out entries at zero and has no Total on a column chart", () => {
	// Arrange
	renderChart({ type: "column", entries: [WIND, GAS, SOLAR, STORAGE] });

	// Act
	pointAt(COLUMN_CENTRES[2] ?? 0);

	// Assert
	expect(readoutRows()).toEqual([
		"Wind6,000MW",
		"Solar3,000MW",
		"Storage200MW",
	]);
	expect(screen.getByText("1 more at 0")).toBeInTheDocument();
	expect(screen.queryByText("Total")).toBeNull();
});

test("a readout shows a net value below zero", () => {
	// Arrange
	renderChart({ type: "column", entries: [WIND, STORAGE] });

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect(readoutRows()).toEqual(["Wind5,000MW", "Storage-800MW"]);
});

test("a hidden entry leaves the readout", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "stacked-column" });
	await user.click(legendEntry("Solar"));

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect(readoutRows()).toEqual(["Wind5,000MW", "Gas500MW"]);
});

test("the pointer leaving the plot clears the readout", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.hover(plot());
	pointAt(COLUMN_CENTRES[0] ?? 0);

	// Act
	await user.unhover(plot());

	// Assert
	expect(readoutRows()).toEqual([]);
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("on a column chart the other columns dim", () => {
	// Arrange
	renderChart({ type: "column" });

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	const opacities = rectsOf(WIND.colour).map(
		(rect) => rect.getAttribute("fill-opacity") ?? "1",
	);
	expect(Number(opacities[1])).toBe(1);
	expect(Number(opacities[0])).toBeLessThan(1);
	expect(Number(opacities[2])).toBeLessThan(1);
});

test("a chart over time draws a crosshair with a dot on each entry", () => {
	// Arrange
	renderChart({ type: "line", entries: [WIND, GAS] });

	// Act
	pointAt(WIDTH - 20);

	// Assert
	expect(plot().querySelector(".ts-chart__crosshair-rule--x")).not.toBeNull();
	const dots = [...document.querySelectorAll("svg[aria-hidden] circle")];
	expect(dots.map((dot) => dot.getAttribute("fill"))).toEqual([
		WIND.colour,
		GAS.colour,
	]);
	expect(new Set(dots.map((dot) => dot.getAttribute("cx"))).size).toBe(1);
	expect(
		within(screen.getByRole("status")).getByText("02:00"),
	).toBeInTheDocument();
});

test("hiding an entry while hovering takes its dot away", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "line", entries: [WIND, GAS] });
	pointAt(WIDTH - 20);

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	const dots = [...document.querySelectorAll("svg[aria-hidden] circle")];
	expect(dots.map((dot) => dot.getAttribute("fill"))).toEqual([WIND.colour]);
});

test("a stacked chart's dots sit on each layer's edge", () => {
	// Arrange
	renderChart({ type: "stacked-area", entries: [WIND, GAS] });

	// Act
	pointAt(40);

	// Assert
	const [wind, gas] = [
		...document.querySelectorAll("svg[aria-hidden] circle"),
	].map((dot) => Number(dot.getAttribute("cy")));
	const zero = Number(
		[...plot().querySelectorAll("text")]
			.find((text) => text.textContent === "0")
			?.getAttribute("y"),
	);
	// Gas stacks 1,000 on Wind's 4,000: its edge is a fifth higher again.
	expect(zero - (gas ?? 0)).toBeCloseTo(((zero - (wind ?? 0)) * 5) / 4);
});

test("a stacked chart's dot for a value below zero sits on its edge below the axis", () => {
	// Arrange
	renderChart({ type: "stacked-area", entries: [WIND, STORAGE] });

	// Act
	pointAt(WIDTH / 2);

	// Assert
	const zero = Number(
		[...plot().querySelectorAll("text")]
			.find((text) => text.textContent === "0")
			?.getAttribute("y"),
	);
	const storage = [
		...document.querySelectorAll(
			`svg[aria-hidden] circle[fill="${STORAGE.colour}"]`,
		),
	].map((dot) => Number(dot.getAttribute("cy")));
	expect(storage).toHaveLength(1);
	expect(storage[0]).toBeGreaterThan(zero + 1);
});

test("the readout flips to the left at the plot's far edge", () => {
	// Arrange
	renderChart({ type: "column" });

	// Act
	pointAt(COLUMN_CENTRES[0] ?? 0);
	const near = screen.getByRole("status").parentElement?.style;
	const nearLeft = near?.left;
	pointAt(COLUMN_CENTRES[2] ?? 0);
	const far = screen.getByRole("status").parentElement?.style;

	// Assert
	expect(nearLeft).not.toBe("");
	expect(far?.left).toBe("");
	expect(far?.right).not.toBe("");
});

test("focusing the chart shows the first position, the arrow keys move the readout and Esc clears it", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	const title = () =>
		within(screen.getByRole("status")).queryByText(/^0\d:00$/);

	// Act
	plot().focus();

	// Assert
	expect(await screen.findByText("00:00", { selector: "span" })).toBeVisible();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(title()).toHaveTextContent("01:00");

	// Act
	await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");

	// Assert
	expect(title()).toHaveTextContent("02:00");

	// Act
	await user.keyboard("{ArrowLeft}");

	// Assert
	expect(title()).toHaveTextContent("01:00");
	expect(readoutRows()).toEqual(["Wind5,000MW", "Solar2,000MW", "Gas500MW"]);

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("axe finds nothing on a chart with a hidden entry and a readout", async () => {
	// Arrange
	const user = userEvent.setup();
	const { container } = renderChart({ type: "stacked-column" });
	await user.click(legendEntry("Gas"));

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
