import axe from "axe-core";
import { expect, onTestFinished, test, vi } from "vitest";
import {
	type ChartEntry,
	ChartPanel,
	type ChartPanelProps,
	type ChartType,
} from "@/components/chart";
import {
	CANVAS_BARS,
	MARGIN,
} from "@/components/chart/renderer-tanstack-definitions";
import { stubPlotRect } from "@/components/chart/testing";
import { fireEvent, renderWithQuery as render, screen } from "@/test/render";

const HOURS = {
	kind: "time",
	snapshots: [
		{ index: 0, label: "00:00" },
		{ index: 1, label: "01:00" },
		{ index: 2, label: "02:00" },
	],
} as const;

const CARRIERS = { kind: "groups", names: ["wind", "gas", "coal"] } as const;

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
const STORAGE: ChartEntry = {
	label: "Storage",
	colour: "#2bb39a",
	values: [300, 0, 200],
	negative: [-500, -800, 0],
};

function renderPanel(props: Partial<ChartPanelProps> & { type: ChartType }) {
	return render(
		<ChartPanel
			title="Dispatch"
			entries={[WIND, GAS]}
			positions={HOURS}
			unit="MW"
			width={600}
			{...props}
		/>,
	);
}

function plot(container: HTMLElement) {
	const svg = container.querySelector("svg");
	if (!svg) throw new Error("No chart drawn");
	return svg;
}

// A turned axis draws its thinned labels at opacity 0.
const shownTexts = (container: HTMLElement) => [
	...plot(container).querySelectorAll<SVGTextElement>(
		'text:not([opacity="0"])',
	),
];

function tickTexts(container: HTMLElement) {
	return shownTexts(container).map((text) => text.textContent);
}

function zeroLine(container: HTMLElement) {
	const zero = shownTexts(container).find((text) => text.textContent === "0");
	if (!zero) throw new Error("No zero tick");
	return Number(zero.getAttribute("y"));
}

function rectsOf(container: HTMLElement, colour: string) {
	return [...plot(container).querySelectorAll(`rect[fill="${colour}"]`)].map(
		(rect) => ({
			x: Number(rect.getAttribute("x")),
			y: Number(rect.getAttribute("y")),
			width: Number(rect.getAttribute("width")),
			height: Number(rect.getAttribute("height")),
		}),
	);
}

function pathsOf(container: HTMLElement, colour: string) {
	return [
		...plot(container).querySelectorAll(
			`path[fill="${colour}"], path[stroke="${colour}"]`,
		),
	];
}

function pathYs(path: Element) {
	const numbers = (path.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g) ?? [];
	return numbers.filter((_, index) => index % 2 === 1).map(Number);
}

test.each(["column", "stacked-column"])(
	"a %s chart draws a column for each entry at each position",
	(type) => {
		// Act
		const { container } = renderPanel({ type: type as ChartType });

		// Assert
		expect(rectsOf(container, WIND.colour)).toHaveLength(3);
		expect(rectsOf(container, GAS.colour)).toHaveLength(3);
		expect(tickTexts(container)).toEqual(
			expect.arrayContaining(["00:00", "01:00", "02:00", "0", "6k"]),
		);
	},
);

test("a column chart sets each entry's column beside the others", () => {
	// Act
	const { container } = renderPanel({ type: "column" });

	// Assert
	const zero = zeroLine(container);
	const [wind] = rectsOf(container, WIND.colour);
	const [gas] = rectsOf(container, GAS.colour);
	expect(gas?.x).toBeGreaterThan(wind?.x ?? 0);
	expect((gas?.y ?? 0) + (gas?.height ?? 0)).toBeCloseTo(zero);
});

test("a column chart draws a net value below zero under the axis", () => {
	// Act
	const { container } = renderPanel({ type: "column", entries: [STORAGE] });

	// Assert
	const zero = zeroLine(container);
	const [first, second, third] = rectsOf(container, STORAGE.colour);
	expect(first?.y).toBeCloseTo(zero);
	expect(second?.y).toBeCloseTo(zero);
	expect((third?.y ?? 0) + (third?.height ?? 0)).toBeCloseTo(zero);
});

test("a column chart draws an entry given only values below zero", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		entries: [{ ...STORAGE, values: [], negative: [-500, -800, -100] }],
	});

	// Assert
	const zero = zeroLine(container);
	const columns = rectsOf(container, STORAGE.colour);
	expect(columns).toHaveLength(3);
	for (const column of columns) expect(column.y).toBeCloseTo(zero);
});

test("a stacked column chart stacks values below zero under the axis", () => {
	// Act
	const { container } = renderPanel({
		type: "stacked-column",
		entries: [WIND, STORAGE],
	});

	// Assert
	const zero = zeroLine(container);
	const storage = rectsOf(container, STORAGE.colour);
	const below = storage.filter((rect) => rect.y >= zero - 0.01);
	expect(below.map((rect) => rect.height > 0)).toEqual([true, true, false]);
	for (const rect of rectsOf(container, WIND.colour)) {
		expect(rect.y + rect.height).toBeCloseTo(zero);
	}
});

test("a bar chart draws a row for each group with its value after the bar", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: CARRIERS,
		entries: [{ ...WIND, values: [6845, 5134, 3423] }],
		unit: "MVA",
	});

	// Assert
	const bars = rectsOf(container, WIND.colour);
	expect(bars).toHaveLength(3);
	expect(bars[0]?.width).toBeGreaterThan(bars[1]?.width ?? 0);
	expect(tickTexts(container)).toEqual(
		expect.arrayContaining(["wind", "gas", "coal", "6,845", "5,134", "3,423"]),
	);
	expect(tickTexts(container)).toEqual(expect.arrayContaining(["0", "2k"]));
	expect(screen.getByText("MVA")).toBeVisible();
});

test("a bar chart draws a row below zero leftward with its value at its end", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: CARRIERS,
		entries: [{ ...STORAGE, values: [0, 0, 300], negative: [-500, -800, 0] }],
	});

	// Assert
	const zero = shownTexts(container).find((text) => text.textContent === "0");
	const below = rectsOf(container, STORAGE.colour).filter(
		(rect) => rect.width > 0 && rect.x < Number(zero?.getAttribute("x")) - 1,
	);
	expect(below).toHaveLength(2);
	for (const rect of below) {
		expect(rect.x + rect.width).toBeCloseTo(Number(zero?.getAttribute("x")), 1);
	}
	const label = shownTexts(container).find(
		(text) => text.textContent === "-500",
	);
	expect(Number(label?.getAttribute("x"))).toBeLessThan(below[0]?.x ?? 0);
	expect(label).toHaveAttribute("text-anchor", "end");
});

test("a bar chart over time draws columns", () => {
	// Act
	const { container } = renderPanel({ type: "bar" });

	// Assert
	const [first] = rectsOf(container, WIND.colour);
	expect(rectsOf(container, WIND.colour)).toHaveLength(3);
	expect(first?.height).toBeGreaterThan(first?.width ?? 0);
	expect(tickTexts(container)).toEqual(
		expect.arrayContaining(["00:00", "02:00"]),
	);
});

test("a line chart draws one line per entry with a dot at each point", () => {
	// Act
	const { container } = renderPanel({ type: "line" });

	// Assert
	expect(
		plot(container).querySelectorAll(`path[stroke="${WIND.colour}"]`),
	).toHaveLength(1);
	expect(
		plot(container).querySelectorAll(`path[stroke="${GAS.colour}"]`),
	).toHaveLength(1);
	expect(
		plot(container).querySelectorAll(`circle[fill="${WIND.colour}"]`),
	).toHaveLength(3);
	expect(tickTexts(container)).toEqual(expect.arrayContaining(["6k"]));
});

test("a line chart over long names shortens them and keeps its end labels inside the plot", () => {
	// Act
	const { container } = renderPanel({
		type: "line",
		positions: {
			kind: "groups",
			names: [
				"expandable_generation:wind_offshore:500_16",
				"CALAPAN:southern_mindoro",
				"gemini_wind_power_project",
			],
		},
	});

	// Assert
	const labels = shownTexts(container);
	const first = labels.find((text) => text.textContent?.startsWith("expand"));
	const last = labels.find((text) => text.textContent?.startsWith("gemini"));
	expect(first?.textContent).toBe("expandable_g…fshore:500_16");
	expect(first?.getAttribute("text-anchor")).toBe("start");
	expect(last?.getAttribute("text-anchor")).toBe("end");
});

test("a column chart over long names keeps its end labels centred", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		positions: {
			kind: "groups",
			names: [
				"expandable_generation:wind_offshore:500_16",
				"CALAPAN:southern_mindoro",
				"gemini_wind_power_project",
			],
		},
	});

	// Assert
	const labels = shownTexts(container);
	const first = labels.find((text) => text.textContent?.startsWith("expand"));
	const last = labels.find((text) => text.textContent?.startsWith("gemini"));
	expect(first?.textContent).toBe("expandable_g…fshore:500_16");
	expect(first?.getAttribute("text-anchor")).toBe("middle");
	expect(last?.getAttribute("text-anchor")).toBe("middle");
});

test("a narrow column chart over many groups drops labels evenly, keeping the first and the last", () => {
	// Arrange
	const names = Array.from({ length: 25 }, (_, index) => `GB${index}`);

	// Act
	const { container } = renderPanel({
		type: "column",
		width: 280,
		entries: [
			{
				...WIND,
				values: names.map((_, index) => 1000 * (index + 1)),
				negative: names.map(() => 0),
			},
		],
		positions: { kind: "groups", names },
	});

	// Assert
	const shown = tickTexts(container).filter((text) => text?.startsWith("GB"));
	expect(shown.length).toBeLessThan(names.length);
	expect(shown.length).toBeGreaterThan(2);
	expect(shown[0]).toBe("GB0");
	expect(shown.at(-1)).toBe("GB24");
	const xs = shownTexts(container)
		.filter((text) => text.textContent?.startsWith("GB"))
		.map((text) => Number(text.getAttribute("x")));
	const gaps = xs.slice(1).map((x, index) => x - (xs[index] ?? 0));
	expect(Math.min(...gaps)).toBeGreaterThanOrEqual(24);
});

const INSTALLED = [
	"Coal",
	"Utility Scale Solar",
	"Combined Cycle Gas",
	"Onshore Wind",
	"Oil",
	"Hydropower",
	"Offshore Wind",
	"Geothermal",
	"Run of River Hydropower",
	"Biomass",
	"Open Cycle Gas",
];

function installed(names: readonly string[] = INSTALLED) {
	return {
		entries: [
			{
				...WIND,
				values: names.map((_, index) => 1000 * (names.length - index)),
				negative: names.map(() => 0),
			},
		],
		positions: { kind: "groups", names },
	} as const;
}

function categoryLabels(container: HTMLElement) {
	const zero = zeroLine(container);
	return shownTexts(container).filter(
		(text) => Number(text.getAttribute("y")) > zero + 4,
	);
}

test("a column chart whose names would overlap turns every one 45° rather than drop it", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		width: 1174,
		height: 354,
		...installed(),
	});

	// Assert
	const labels = categoryLabels(container);
	expect(labels.map((text) => text.textContent)).toEqual([
		"Coal",
		"Utility Scale Solar",
		"Combined Cycle Gas",
		"Onshore Wind",
		"Oil",
		"Hydropower",
		"Offshore Wind",
		"Geothermal",
		"Run of Ri…dropower",
		"Biomass",
		"Open Cycle Gas",
	]);
	for (const label of labels)
		expect(label.getAttribute("transform")).toMatch(/^rotate\(-45 /);
	expect(zeroLine(container)).toBeLessThan(354 - MARGIN.bottom - 40);
});

test("a column chart whose names fit level draws them level, with the plot as before", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		height: 354,
		positions: CARRIERS,
		entries: [WIND],
	});

	// Assert
	const labels = categoryLabels(container);
	expect(labels.map((text) => text.textContent)).toEqual([
		"wind",
		"gas",
		"coal",
	]);
	for (const label of labels)
		expect(label.hasAttribute("transform")).toBe(false);
	expect(zeroLine(container)).toBeCloseTo(354 - MARGIN.bottom, 0);
});

test.each([
	["half", 562],
	["third", 358],
])("a %s-width column chart over 11 carriers names every bar", (_, width) => {
	// Act
	const { container } = renderPanel({
		type: "stacked-column",
		width,
		height: 354,
		...installed(),
	});

	// Assert
	expect(categoryLabels(container)).toHaveLength(INSTALLED.length);
});

test("names a last label ended under its bar would overlap are turned, not dropped", () => {
	// Arrange
	// Centred, the long last name clears "I"; ended under its bar, it reaches across it.
	const names = ["A", "B", "C", "I", "W".repeat(11)];

	// Act
	const { container } = renderPanel({
		type: "column",
		width: 358,
		height: 354,
		...installed(names),
	});

	// Assert
	expect(categoryLabels(container)).toHaveLength(names.length);
});

test("a dense column chart keeps its label strip when a resize thins its longest label away", () => {
	// Arrange
	const names = Array.from({ length: 31 }, (_, index) =>
		index === 3 ? "Combined Cycle Gas Turbine North" : `GB${index}`,
	);
	const strip = (width: number) => {
		const { container, unmount } = renderPanel({
			type: "column",
			width,
			height: 354,
			...installed(names),
		});
		const height = 354 - zeroLine(container);
		unmount();
		return height;
	};

	// Act
	const narrow = strip(372);
	const wide = strip(500);

	// Assert
	expect(wide).toBeCloseTo(narrow, -1);
	expect(narrow).toBeGreaterThan(60);
});

test("a short column chart cuts its turned labels to keep 40% of its height", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		width: 1174,
		height: 180,
		...installed(),
	});

	// Assert
	const labels = categoryLabels(container);
	expect(labels).toHaveLength(INSTALLED.length);
	expect(labels[1]?.textContent).toContain("…");
	// Labels are cut by Figtree's widths, but jsdom has no canvas, so the library sizes
	// the strip by its estimate, a few percent wider on these names.
	expect(180 - zeroLine(container)).toBeLessThanOrEqual(0.4 * 180 * 1.05);
});

test("a turned first label is cut to the room left of its bar", () => {
	// Arrange
	// A Q paints 0.78em in Figtree, past the library's 0.64em estimate; the ellipsis is
	// taken as 1em.
	const wide = "Q".repeat(40);

	// Act
	const { container } = renderPanel({
		type: "column",
		width: 358,
		height: 354,
		...installed([wide, ...INSTALLED]),
	});

	// Assert
	const first = categoryLabels(container)[0];
	const text = first?.textContent ?? "";
	expect(text).toContain("…");
	const width = ((text.length - 1) * 0.78 + 1) * 10;
	expect(
		Number(first?.getAttribute("x")) - width * Math.SQRT1_2,
	).toBeGreaterThanOrEqual(0);
});

test("a turned label of wide capitals is cut to 110px in Figtree", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		width: 1174,
		height: 354,
		...installed([
			...INSTALLED.slice(0, 5),
			"Q".repeat(40),
			...INSTALLED.slice(5),
		]),
	});

	// Assert
	const text = categoryLabels(container)[5]?.textContent ?? "";
	expect(text).toContain("…");
	expect(((text.length - 1) * 0.78 + 1) * 11).toBeLessThanOrEqual(110);
});

test("accented names that fit level stay level", () => {
	// Arrange
	// Outside Figtree's table, "é" would measure as 1em; as "e" it is 0.55em.
	const names = Array.from({ length: 12 }, () => "éééééé");

	// Act
	const { container } = renderPanel({
		type: "column",
		width: 700,
		height: 354,
		...installed(names),
	});

	// Assert
	for (const label of categoryLabels(container))
		expect(label.hasAttribute("transform")).toBe(false);
});

test("names the library's estimate fits level but Figtree paints too wide are turned", () => {
	// Arrange
	// A 1 is 0.28em by the estimate and 0.42em in Figtree.
	const names = Array.from({ length: 12 }, () => "1".repeat(9));

	// Act
	const { container } = renderPanel({
		type: "column",
		width: 600,
		height: 354,
		...installed(names),
	});

	// Assert
	const labels = categoryLabels(container);
	expect(labels).toHaveLength(names.length);
	for (const label of labels)
		expect(label.getAttribute("transform")).toMatch(/^rotate\(-45 /);
});

test("a column chart over 120 groups spreads its labels evenly up to the last", () => {
	// Arrange
	const names = Array.from({ length: 120 }, (_, index) => `GB${index}`);

	// Act
	const { container } = renderPanel({
		type: "column",
		width: 1174,
		height: 354,
		...installed(names),
	});

	// Assert
	const labels = categoryLabels(container);
	expect(labels[0]?.textContent).toBe("GB0");
	expect(labels.at(-1)?.textContent).toBe("GB119");
	const xs = labels.map((text) => Number(text.getAttribute("x")));
	const gaps = xs.slice(1).map((x, index) => x - (xs[index] ?? 0));
	expect(Math.min(...gaps)).toBeGreaterThanOrEqual((11 + 4) / Math.SQRT1_2);
	expect(Math.max(...gaps) / Math.min(...gaps)).toBeLessThan(1.4);
});

test("a stacked column chart over a week of hours keeps its last label inside the plot", () => {
	// Arrange
	const snapshots = Array.from({ length: 168 }, (_, index) => ({
		index,
		label: `${1 + Math.floor(index / 24)} Jan 2013, ${String(index % 24).padStart(2, "0")}:00`,
	}));
	const values = snapshots.map(() => 10);

	// Act
	const { container } = renderPanel({
		type: "stacked-column",
		positions: { kind: "time", snapshots },
		entries: [{ ...WIND, values, negative: values.map(() => 0) }],
	});

	// Assert
	const labels = shownTexts(container);
	const first = labels.find((text) => text.textContent === "1 Jan 2013, 00:00");
	const last = labels.find((text) => text.textContent === "7 Jan 2013, 23:00");
	expect(first?.getAttribute("text-anchor")).toBe("middle");
	expect(last?.getAttribute("text-anchor")).toBe("end");
});

test("a narrow column chart keeps a long last label centred where it fits at 10px", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		width: 290,
		positions: {
			kind: "groups",
			names: ["A", "expandable_generation:wind_offshore:500_16"],
		},
	});

	// Assert
	const last = shownTexts(container).find((text) =>
		text.textContent?.startsWith("expand"),
	);
	expect(last?.getAttribute("text-anchor")).toBe("middle");
});

test("a column chart 400px wide measures its last label at 11px, as TanStack draws it", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		width: 400,
		positions: {
			kind: "groups",
			names: ["A", "B", "expandable_generation:wind_offshore:500_16"],
		},
	});

	// Assert
	const last = shownTexts(container).find((text) =>
		text.textContent?.startsWith("expand"),
	);
	expect(last?.getAttribute("text-anchor")).toBe("end");
});

test("a line chart over more than 48 points draws no dots", () => {
	// Arrange
	const snapshots = Array.from({ length: 49 }, (_, index) => ({
		index,
		label: String(index),
	}));
	const values = snapshots.map(() => 10);

	// Act
	const { container } = renderPanel({
		type: "line",
		positions: { kind: "time", snapshots },
		entries: [{ ...WIND, values, negative: values.map(() => 0) }],
	});

	// Assert
	expect(plot(container).querySelectorAll("circle")).toHaveLength(0);
});

test.each(["line", "area", "stacked-area", "stacked-line"])(
	"a %s chart of a year of hours draws at most four points per pixel",
	(type) => {
		// Arrange
		const snapshots = Array.from({ length: 8760 }, (_, index) => ({
			index,
			label: String(index),
		}));
		const values = snapshots.map(({ index }) => index % 24);

		// Act
		const { container } = renderPanel({
			type: type as ChartType,
			positions: { kind: "time", snapshots },
			entries: [{ ...WIND, values, negative: values.map(() => 0) }],
		});

		// Assert
		const path = plot(container).querySelector(
			`path[${type === "line" || type === "stacked-line" ? "stroke" : "fill"}="${WIND.colour}"]`,
		);
		const vertices = path?.getAttribute("d")?.match(/[ML]/g)?.length ?? 0;
		expect(vertices).toBeGreaterThan(0);
		expect(vertices).toBeLessThanOrEqual(
			4 * 600 * (type.includes("area") ? 2 : 1),
		);
	},
);

test.each(["area", "stacked-area", "stacked-line"])(
	"a %s chart draws one shape per entry",
	(type) => {
		// Act
		const { container } = renderPanel({ type: type as ChartType });

		// Assert
		expect(pathsOf(container, WIND.colour)).toHaveLength(1);
		expect(pathsOf(container, GAS.colour)).toHaveLength(1);
		expect(tickTexts(container)).toEqual(
			expect.arrayContaining(["00:00", "02:00", "0"]),
		);
	},
);

test.each(["area", "stacked-area", "stacked-line"])(
	"a %s chart draws values below zero under the axis",
	(type) => {
		// Act
		const { container } = renderPanel({
			type: type as ChartType,
			entries: [WIND, STORAGE],
		});

		// Assert
		const zero = zeroLine(container);
		const storage = pathsOf(container, STORAGE.colour).flatMap(pathYs);
		expect(Math.max(...storage)).toBeGreaterThan(zero + 1);
		for (const y of pathsOf(container, WIND.colour).flatMap(pathYs)) {
			expect(y).toBeLessThanOrEqual(zero + 0.01);
		}
	},
);

test("an area chart lays each entry over the others from zero", () => {
	// Act
	const { container } = renderPanel({ type: "area" });

	// Assert
	const wind = pathsOf(container, WIND.colour).flatMap(pathYs);
	const gas = pathsOf(container, GAS.colour).flatMap(pathYs);
	expect(Math.min(...gas)).toBeGreaterThan(Math.min(...wind));
});

test("a stacked line draws an entry wholly below zero once", () => {
	// Act
	const { container } = renderPanel({
		type: "stacked-line",
		entries: [
			WIND,
			{ ...STORAGE, values: [0, 0, 0], negative: [-500, -800, -100] },
		],
	});

	// Assert
	expect(pathsOf(container, STORAGE.colour)).toHaveLength(1);
});

test("a pie's centre is the chart's own width", () => {
	// Act
	const { container } = renderPanel({ type: "pie" });

	// Assert
	const width = screen
		.getByRole("img", { name: "Dispatch" })
		.getAttribute("viewBox")
		?.split(" ")[2];
	expect(container.firstElementChild).toHaveStyle({ width: `${width}px` });
});

test("a pie draws one slice per entry and prints the total and unit in its centre", () => {
	// Act
	const { container } = renderPanel({
		type: "pie",
		entries: [
			{ ...WIND, values: [400_000, 300_000, 200_000] },
			{ ...GAS, values: [100_000, 100_000, 100_000] },
		],
		unit: "MWh",
	});

	// Assert
	expect(pathsOf(container, WIND.colour)).toHaveLength(1);
	expect(pathsOf(container, GAS.colour)).toHaveLength(1);
	expect(screen.getByText("1.2M")).toBeVisible();
	expect(screen.getByText("MWh")).toBeVisible();
});

test("a pointer over a pie's slice dims the others and reads out its value and share", () => {
	// Arrange
	stubPlotRect(600, 280);
	const { container } = renderPanel({
		type: "pie",
		entries: [
			{ ...WIND, values: [400_000, 300_000, 200_000] },
			{ ...GAS, values: [100_000, 100_000, 100_000] },
		],
		unit: "MWh",
	});

	// Act: Wind takes the first three quarters clockwise from twelve o'clock.
	fireEvent.pointerMove(plot(container), { clientX: 400, clientY: 140 });

	// Assert
	const readout = screen.getByRole("status");
	expect(readout).toHaveTextContent("Wind");
	expect(readout).toHaveTextContent("900,000");
	expect(readout).toHaveTextContent("75%");
	const opacity = (colour: string) =>
		Number(pathsOf(container, colour)[0]?.getAttribute("fill-opacity") ?? 1);
	expect(opacity(WIND.colour)).toBe(1);
	expect(opacity(GAS.colour)).toBeLessThan(1);
});

test("a pie's readout keeps a compact card's width over a slice in a narrow pie's middle", () => {
	// Arrange
	stubPlotRect(300, 280);
	const { container } = renderPanel({
		type: "pie",
		width: 300,
		entries: [
			{ ...WIND, values: [990, 0, 0] },
			{ ...GAS, values: [10, 0, 0] },
		],
	});

	// Act
	fireEvent.pointerMove(plot(container), { clientX: 150, clientY: 220 });

	// Assert
	const card = screen
		.getByRole("status")
		.closest<HTMLElement>('[data-slot="chart-readout"]');
	expect(Number.parseFloat(card?.style.maxWidth ?? "")).toBeGreaterThanOrEqual(
		176,
	);
});

test("a treemap tiles each positive entry by its total, largest top-left, with no total", () => {
	// Act
	const { container } = renderPanel({
		type: "treemap",
		entries: [
			{ ...GAS, values: [100_000, 100_000, 100_000] },
			{ ...WIND, values: [400_000, 300_000, 200_000] },
			{ ...STORAGE, values: [0, 0, 0], negative: [0, 0, 0] },
		],
		unit: "MWh",
	});

	// Assert
	const [wind] = rectsOf(container, WIND.colour);
	const [gas] = rectsOf(container, GAS.colour);
	expect(rectsOf(container, STORAGE.colour)).toEqual([]);
	if (!wind || !gas) throw new Error("No tiles drawn");
	// Each tile is painted inset from its cell, so the areas are near 3:1, not exact.
	expect((wind.width * wind.height) / (gas.width * gas.height)).toBeCloseTo(
		3,
		1,
	);
	expect(wind.x).toBeLessThanOrEqual(gas.x);
	expect(wind.y).toBeLessThanOrEqual(gas.y);
	expect(screen.queryByText("1.2M")).toBeNull();
});

test("a pointer over a treemap's tile dims the others and reads out its value and share", () => {
	// Arrange
	stubPlotRect(600, 280);
	const { container } = renderPanel({
		type: "treemap",
		entries: [
			{ ...WIND, values: [400_000, 300_000, 200_000] },
			{ ...GAS, values: [100_000, 100_000, 100_000] },
		],
		unit: "MWh",
	});
	const [wind] = rectsOf(container, WIND.colour);
	if (!wind) throw new Error("No tile drawn");

	// Act
	fireEvent.pointerMove(plot(container), {
		clientX: wind.x + wind.width / 2,
		clientY: wind.y + wind.height / 2,
	});

	// Assert
	const readout = screen.getByRole("status");
	expect(readout).toHaveTextContent("Wind");
	expect(readout).toHaveTextContent("900,000");
	expect(readout).toHaveTextContent("75%");
	const opacity = (colour: string) =>
		Number(
			plot(container)
				.querySelector(`rect[fill="${colour}"]`)
				?.getAttribute("fill-opacity") ?? 1,
		);
	expect(opacity(WIND.colour)).toBe(1);
	expect(opacity(GAS.colour)).toBeLessThan(1);
});

test("a treemap's readout opens leftward over a tile at the plot's right edge", () => {
	// Arrange
	stubPlotRect(600, 280);
	const { container } = renderPanel({
		type: "treemap",
		entries: [
			{ ...WIND, values: [400_000, 300_000, 200_000] },
			{ ...GAS, values: [100_000, 100_000, 100_000] },
		],
	});
	const [gas] = rectsOf(container, GAS.colour);
	if (!gas) throw new Error("No tile drawn");

	// Act
	fireEvent.pointerMove(plot(container), {
		clientX: gas.x + gas.width / 2,
		clientY: gas.y + gas.height / 2,
	});

	// Assert
	const card = screen
		.getByRole("status")
		.closest<HTMLElement>('[data-slot="chart-readout"]');
	const right = Number.parseFloat(card?.style.right ?? "");
	expect(card?.style.left).toBe("");
	expect(right).toBeGreaterThan(0);
	expect(Number.parseFloat(card?.style.maxWidth ?? "")).toBeLessThanOrEqual(
		600 - right,
	);
});

test.each([
	["", "Gas"],
	["Wind", "Wind"],
])(
	"a treemap gives a tile to each entry, labelled %j and %j",
	(first, second) => {
		// Act
		const { container } = renderPanel({
			type: "treemap",
			entries: [
				{ ...WIND, label: first },
				{ ...GAS, label: second },
			],
		});

		// Assert
		expect(rectsOf(container, WIND.colour)).toHaveLength(1);
		expect(rectsOf(container, GAS.colour)).toHaveLength(1);
	},
);

test("a treemap paints a tile for a share of half a percent", () => {
	// Act: the small tile's cell is 3px wide.
	const { container } = renderPanel({
		type: "treemap",
		positions: { kind: "groups", names: [""] },
		entries: [
			{ ...WIND, values: [995] },
			{ ...GAS, values: [5] },
		],
	});

	// Assert
	const [gas] = rectsOf(container, GAS.colour);
	expect((gas?.width ?? 0) * (gas?.height ?? 0)).toBeGreaterThan(0);
});

test("a treemap draws a sliver whose float error would put it past the plot's edge", () => {
	// Act: at 600px wide, the last tile's row lands a hair outside the plot.
	const { container } = renderPanel({
		type: "treemap",
		positions: { kind: "groups", names: [""] },
		entries: [1000, 400, 250, 120, 60, 30, 13, 7, 3, 0.01].map(
			(value, index) => ({
				...WIND,
				label: `Unit ${index}`,
				values: [value],
			}),
		),
	});

	// Assert
	expect(rectsOf(container, WIND.colour)).toHaveLength(10);
});

test("a treemap's tile shows its name and share, its share alone, or nothing, by what fits", () => {
	// Act: Wind fills the left of the plot; the rest share a column 60px wide.
	renderPanel({
		type: "treemap",
		positions: { kind: "groups", names: [""] },
		entries: [
			{ ...WIND, values: [90] },
			{ ...GAS, label: "Combined Cycle Gas", values: [9] },
			{ ...STORAGE, label: "Coal", values: [1], negative: [0] },
		],
	});

	// Assert
	expect(screen.getByText("Wind")).toBeVisible();
	expect(screen.getByText("90%")).toBeVisible();
	expect(screen.getByText("9%")).toBeVisible();
	expect(screen.queryByText("Combined Cycle Gas")).toBeNull();
	expect(screen.queryByText("Coal")).toBeNull();
	expect(screen.queryByText("1%")).toBeNull();
});

test("a treemap of one entry fills the plot with one tile", () => {
	// Act
	const { container } = renderPanel({ type: "treemap", entries: [WIND] });

	// Assert
	expect(rectsOf(container, WIND.colour)).toHaveLength(1);
});

test("ticks print thousands as k and millions as M", () => {
	// Act
	const { container } = renderPanel({
		type: "column",
		entries: [{ ...WIND, values: [1_200_000, 0, 0] }],
	});

	// Assert
	expect(tickTexts(container)).toEqual(
		expect.arrayContaining(["0", "200k", "1.2M"]),
	);
});

test("the unit prints once above the value axis", () => {
	// Act
	renderPanel({ type: "column" });

	// Assert
	expect(screen.getAllByText("MW")).toHaveLength(1);
});

test("a hovered position given to the panel dims the other columns", () => {
	// Act
	const { container } = renderPanel({ type: "column", hovered: 1 });

	// Assert
	const opacities = [
		...plot(container).querySelectorAll(`rect[fill="${WIND.colour}"]`),
	].map((rect) => Number(rect.getAttribute("fill-opacity") ?? 1));
	expect(opacities[1]).toBe(1);
	expect(opacities[0]).toBeLessThan(1);
});

test("a given y range fixes the value axis", () => {
	// Act
	const { container } = renderPanel({ type: "line", yRange: [0, 20_000] });

	// Assert
	expect(tickTexts(container)).toEqual(expect.arrayContaining(["20k"]));
});

test.each([
	"column",
	"stacked-column",
	"bar",
	"line",
	"area",
	"stacked-area",
	"stacked-line",
])("a %s chart with no entries draws its axes", (type) => {
	// Act
	const { container } = renderPanel({ type: type as ChartType, entries: [] });

	// Assert
	expect(screen.getByRole("img", { name: "Dispatch" })).toBeVisible();
	expect(tickTexts(container)).toEqual(expect.arrayContaining(["00:00"]));
});

test.each(["pie", "treemap"] as const)(
	"a %s with no entries draws without throwing",
	(type) => {
		// Act
		renderPanel({ type, entries: [] });

		// Assert
		expect(screen.getByRole("img", { name: "Dispatch" })).toBeVisible();
	},
);

test("a given y range is drawn as given", () => {
	// Act
	const { container } = renderPanel({ type: "line", yRange: [103, 209] });

	// Assert
	const values = tickTexts(container)
		.map(Number)
		.filter((value) => value > 0);
	expect(values.length).toBeGreaterThan(0);
	expect(Math.min(...values)).toBeGreaterThanOrEqual(103);
	expect(Math.max(...values)).toBeLessThanOrEqual(209);
});

test("given y ticks fix the value axis from the first to the last", () => {
	// Act
	const { container } = renderPanel({
		type: "line",
		height: 180,
		yTicks: [0, 2000, 4000, 6000, 8000, 10_000],
	});

	// Assert
	expect(tickTexts(container)).toEqual(
		expect.arrayContaining(["0", "2k", "4k", "6k", "8k", "10k"]),
	);
});

test("given y ticks on a bar chart print apart", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		width: 280,
		positions: { kind: "groups", names: ["A"] },
		entries: [{ ...WIND, values: [1.3], negative: [0] }],
		yTicks: [0, 0.5, 1, 1.5],
	});

	// Assert
	const labels = [
		...plot(container).querySelectorAll('[data-ts-key^="x-tick-label"]'),
	].map((text) => text.textContent);
	expect(labels).toEqual(["0", "0.5", "1", "1.5"]);
});

test("a bar row whose parts cancel out prints its zero total", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: { kind: "groups", names: ["A"] },
		entries: [{ ...STORAGE, values: [5000], negative: [-5000] }],
	});

	// Assert
	const totals = shownTexts(container).filter(
		(text) => !text.getAttribute("data-ts-key")?.includes("tick-label"),
	);
	expect(totals.map((text) => text.textContent)).toContain("0");
});

test("adjacent ticks print apart", () => {
	// Act
	const { container } = renderPanel({ type: "line", yRange: [1000, 1020] });

	// Assert
	expect(tickTexts(container)).toEqual(
		expect.arrayContaining(["1k", "1.01k", "1.02k"]),
	);
});

test("a bar row far below zero keeps its value clear of the group names", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: { kind: "groups", names: ["wind", "battery", "gas"] },
		entries: [
			{ ...STORAGE, values: [0, 0, 0], negative: [-10_000, -5000, -2000] },
		],
	});

	// Assert
	const texts = shownTexts(container);
	const at = (content: string) =>
		Number(
			texts.find((text) => text.textContent === content)?.getAttribute("x"),
		);
	// "-10,000" printed at 11px is about 42px wide, drawn leftward from its anchor.
	expect(at("-10,000") - 42).toBeGreaterThan(at("wind") + 4);
});

test.each(["area", "stacked-area", "stacked-line"])(
	"a %s chart over one snapshot marks its point",
	(type) => {
		// Act
		const { container } = renderPanel({
			type: type as ChartType,
			positions: { kind: "time", snapshots: [{ index: 0, label: "00:00" }] },
			entries: [{ ...STORAGE, values: [0], negative: [-50] }],
		});

		// Assert
		expect(
			plot(container).querySelectorAll(`circle[fill="${STORAGE.colour}"]`),
		).toHaveLength(1);
	},
);

test("a stacked line over a year of hours draws", () => {
	// Arrange
	const hours = Array.from({ length: 8760 }, (_, index) => ({
		index,
		label: String(index),
	}));
	const entries = Array.from({ length: 12 }, (_, index) => ({
		...STORAGE,
		label: String(index),
		values: hours.map(() => 10),
		negative: hours.map(() => -5),
	}));

	// Act
	renderPanel({
		type: "stacked-line",
		positions: { kind: "time", snapshots: hours },
		entries,
	});

	// Assert
	expect(screen.getByRole("img", { name: "Dispatch" })).toBeVisible();
});

test.each(["line", "area", "stacked-area", "stacked-line"])(
	"a %s chart keeps its last label inside the panel",
	(type) => {
		// Act
		const { container } = renderPanel({
			type: type as ChartType,
			positions: {
				kind: "time",
				snapshots: [
					{ index: 0, label: "2013-01-01 22:00" },
					{ index: 1, label: "2013-01-01 23:00" },
				],
			},
			entries: [{ ...WIND, values: [1, 2], negative: [0, 0] }],
		});

		// Assert
		const last = shownTexts(container).find(
			(text) => text.textContent === "1 Jan 2013, 23:00",
		);
		expect(last?.getAttribute("text-anchor")).toBe("end");
		expect(Number(last?.getAttribute("x"))).toBeLessThanOrEqual(
			600 - MARGIN.right,
		);
	},
);

test("a bar chart keeps its unit inside the panel", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: CARRIERS,
		entries: [{ ...WIND, values: [6845, 5134, 3423] }],
		unit: "MVA",
	});

	// Assert
	const unit = shownTexts(container).find((text) => text.textContent === "MVA");
	expect(Number(unit?.getAttribute("y"))).toBeLessThan(280 - 8);
});

test.each(["column", "bar", "line"])(
	"a %s chart prints its axis text at full strength",
	(type) => {
		// Act
		const { container } = renderPanel({ type: type as ChartType });

		// Assert
		for (const text of shownTexts(container)) {
			expect(text.getAttribute("fill-opacity") ?? "1").toBe("1");
		}
	},
);

test.each([
	[1000, -300],
	[100, -500],
])("a bar row of %d and %d stays inside the plot", (above, below) => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: { kind: "groups", names: ["A"] },
		entries: [
			{ ...WIND, values: [above], negative: [0] },
			{ ...STORAGE, values: [0], negative: [below] },
		],
	});

	// Assert
	const xs = [...plot(container).querySelectorAll("line")].map((line) =>
		Number(line.getAttribute("x1")),
	);
	const [left, right] = [Math.min(...xs), Math.max(...xs)];
	const bars = [
		...rectsOf(container, WIND.colour),
		...rectsOf(container, STORAGE.colour),
	].filter((rect) => rect.width > 0);
	expect(bars).toHaveLength(2);
	for (const bar of bars) {
		expect(bar.x).toBeGreaterThanOrEqual(left - 0.5);
		expect(bar.x + bar.width).toBeLessThanOrEqual(right + 0.5);
	}
});

test.each(["bar", "stacked-line"])(
	"a %s chart of zeros draws a value axis",
	(type) => {
		// Act
		const { container } = renderPanel({
			type: type as ChartType,
			positions: type === "bar" ? CARRIERS : HOURS,
			entries: [{ ...WIND, values: [0, 0, 0] }],
		});

		// Assert
		expect(tickTexts(container)).toEqual(expect.arrayContaining(["0", "1"]));
	},
);

test("a line chart's value axis starts at zero", () => {
	// Act
	const { container } = renderPanel({ type: "line", entries: [WIND] });

	// Assert
	expect(tickTexts(container)).toEqual(expect.arrayContaining(["0", "6k"]));
});

test("a pie draws entries that share a label after a resize", () => {
	// Arrange
	const entries = [WIND, { ...GAS, label: WIND.label }];
	const { container, rerender } = renderPanel({ type: "pie", entries });

	// Act
	rerender(
		<ChartPanel
			type="pie"
			title="Dispatch"
			entries={entries}
			positions={HOURS}
			unit="MW"
			width={500}
		/>,
	);

	// Assert
	expect(pathsOf(container, WIND.colour)).toHaveLength(1);
	expect(pathsOf(container, GAS.colour)).toHaveLength(1);
});

test("a bar row below zero keeps its value clear of its group name beside a large row", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: { kind: "groups", names: ["Battery", "Gas"] },
		entries: [{ ...STORAGE, values: [0, 40_000], negative: [-8000, 0] }],
	});

	// Assert
	const texts = shownTexts(container);
	const at = (content: string) =>
		Number(
			texts.find((text) => text.textContent === content)?.getAttribute("x"),
		);
	// "-8,000" printed at 11px is about 36px wide, drawn leftward from its anchor.
	expect(at("-8,000") - 36).toBeGreaterThan(at("Battery") + 4);
});

test.each([
	[0.043, "0.043"],
	[-0.043, "-0.043"],
])("a bar of %d prints %s after it", (value, printed) => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: { kind: "groups", names: ["A"] },
		entries: [
			{
				...WIND,
				values: [Math.max(value, 0)],
				negative: [Math.min(value, 0)],
			},
		],
	});

	// Assert
	expect(tickTexts(container)).toContain(printed);
});

test("a bar's value label stays inside the panel", () => {
	// Act
	const { container } = renderPanel({
		type: "bar",
		positions: { kind: "groups", names: ["A", "B"] },
		entries: [{ ...WIND, values: [9_950_000, 100], negative: [0, 0] }],
	});

	// Assert
	const label = shownTexts(container).find(
		(text) => text.textContent === "9,950,000",
	);
	// "9,950,000" printed at 11px is about 60px wide, drawn rightward from its anchor.
	expect(Number(label?.getAttribute("x")) + 60).toBeLessThanOrEqual(600);
});

test.each([
	"column",
	"stacked-column",
	"bar",
	"line",
	"area",
	"stacked-area",
	"stacked-line",
	"pie",
	"treemap",
])("a %s chart has no accessibility violations", async (type) => {
	// Act
	const { container } = renderPanel({
		type: type as ChartType,
		entries: [WIND, STORAGE],
		positions: type === "bar" ? CARRIERS : HOURS,
	});

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test.each([
	["column", CANVAS_BARS, 0],
	["column", CANVAS_BARS + 1, 1],
	["stacked-column", CANVAS_BARS + 1, 1],
] as const)(
	"a %s chart of %i bars paints them on a canvas (%i) or as SVG (0), its axes SVG either way",
	(type, bars, canvases) => {
		// Arrange
		// jsdom has no 2D context; this one takes every call and reads back nothing.
		const context: object = new Proxy(
			{},
			{
				get: (_, key) =>
					key === "canvas"
						? document.createElement("canvas")
						: key === "measureText"
							? () => ({ width: 0 })
							: () => context,
				set: () => true,
			},
		);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
			context as CanvasRenderingContext2D,
		);
		onTestFinished(() => {
			vi.restoreAllMocks();
		});
		const snapshots = Array.from({ length: bars }, (_, index) => ({
			index,
			label: String(index),
		}));

		// Act
		const { container } = renderPanel({
			type,
			entries: [{ ...WIND, values: snapshots.map(() => 1), negative: [] }],
			positions: { kind: "time", snapshots },
		});

		// Assert
		expect(container.querySelectorAll("canvas").length > 0).toBe(canvases > 0);
		expect(rectsOf(container, WIND.colour)).toHaveLength(canvases ? 0 : bars);
		expect(container.querySelectorAll("svg text").length).toBeGreaterThan(0);
	},
);
