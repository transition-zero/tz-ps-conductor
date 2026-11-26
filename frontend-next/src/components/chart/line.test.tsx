import axe from "axe-core";
import { expect, test } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	type PlotRect,
} from "@/components/chart";
import {
	COUNT,
	drag,
	HEIGHT,
	HOURS,
	plot,
	stubPlotRect,
	WIDTH,
} from "@/components/chart/testing";
import {
	renderWithQuery as render,
	screen,
	userEvent,
	within,
} from "@/test/render";

const SPIKE = 30;
const LOAD: ChartEntry = {
	label: "Load",
	colour: "#3b6fd6",
	values: Array.from({ length: COUNT }, () => 10),
	negative: [],
	band: {
		lower: Array.from({ length: COUNT }, () => 5),
		upper: Array.from({ length: COUNT }, (_, index) =>
			index === SPIKE ? 400 : 20,
		),
	},
};
const SAVED: ChartEntry = {
	label: "Saved",
	colour: "#706b68",
	values: Array.from({ length: COUNT }, () => 8),
	negative: [],
};

function renderLine(props: Partial<ChartProps> = {}) {
	stubPlotRect(WIDTH, HEIGHT);
	return render(
		<Chart
			type="line"
			title="Dispatch"
			entries={[LOAD]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			{...props}
		/>,
	);
}

const bandOf = (colour: string) =>
	plot().querySelector(`path[fill="${colour}"]`);
const linesOf = (colour: string) => [
	...plot().querySelectorAll(`path[stroke="${colour}"]`),
];
const pointsIn = (path: Element | null | undefined) =>
	((path?.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g) ?? []).length / 2;
const ticks = () =>
	[...plot().querySelectorAll("text")].map((text) => text.textContent);

test("a band draws behind its line, and the value axis reaches a spike in it", () => {
	// Act
	renderLine();

	// Assert
	const band = bandOf(LOAD.colour);
	const [line] = linesOf(LOAD.colour);
	if (!band || !line) throw new Error("a band and a line are drawn");
	expect(
		band.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(ticks()).toContain("400");
});

test("panels on one y-axis reach a spike in another panel's band", () => {
	// Act
	renderLine({
		entries: [LOAD, SAVED],
		facets: {
			panels: [
				{ title: "North", entries: [LOAD] },
				{ title: "South", entries: [SAVED] },
			],
			total: 2,
		},
	});

	// Assert
	const south = screen.getByRole("img", { name: "Dispatch: South" });
	expect(
		[...south.querySelectorAll("text")].map((text) => text.textContent),
	).toContain("400");
});

test("a value that is not a number leaves the shared y-axis whole", () => {
	// Act
	renderLine({
		entries: [LOAD, SAVED],
		facets: {
			panels: [
				{ title: "North", entries: [LOAD] },
				{
					title: "South",
					entries: [{ ...SAVED, values: [Number.NaN, ...SAVED.values] }],
				},
			],
			total: 2,
		},
	});

	// Assert
	const south = screen.getByRole("img", { name: "Dispatch: South" });
	expect(
		[...south.querySelectorAll("text")].map((text) => text.textContent),
	).toContain("400");
});

test("a band follows the time window", () => {
	// Arrange
	let rect: PlotRect | undefined;
	renderLine({
		onPlot: (next) => {
			rect = next;
		},
	});
	const at = (position: number) =>
		(rect?.x ?? 0) + ((rect?.width ?? 0) * (position - 0.4)) / (COUNT - 1);

	// Act
	drag(4, 20, at);

	// Assert
	const [line] = linesOf(LOAD.colour);
	expect(pointsIn(line)).toBeLessThan(COUNT);
	expect(pointsIn(bandOf(LOAD.colour))).toBe(2 * pointsIn(line));
});

test("a value that is not a number leaves a gap in the line", () => {
	// Act
	renderLine({
		entries: [
			{
				...SAVED,
				values: SAVED.values.map((value, index) =>
					index === 10 ? Number.NaN : value,
				),
			},
		],
	});

	// Assert
	expect(linesOf(SAVED.colour)).toHaveLength(2);
});

test("a dashed entry draws its line dashed, and its legend swatch too", () => {
	// Act
	renderLine({ entries: [LOAD, { ...SAVED, dashed: true }] });

	// Assert
	const [dashed] = linesOf(SAVED.colour);
	const [solid] = linesOf(LOAD.colour);
	expect(dashed?.getAttribute("stroke-dasharray")).toBeTruthy();
	expect(solid?.getAttribute("stroke-dasharray")).toBeFalsy();
	const swatch = screen
		.getByRole("button", { name: "Saved" })
		.querySelector("span");
	expect(swatch).toHaveAttribute("data-dashed", "true");
});

test("the readout leaves out an entry whose value is not a number", async () => {
	// Arrange
	const user = userEvent.setup();
	renderLine({
		entries: [
			LOAD,
			{
				...SAVED,
				values: SAVED.values.map((value, index) =>
					index === 1 ? Number.NaN : value,
				),
			},
		],
	});
	plot().focus();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	const rows = within(screen.getByRole("status"))
		.getAllByRole("listitem")
		.map((row) => row.textContent);
	expect(rows).toEqual(["Load10MW"]);
});

test("the legend ranks an entry by the numbers it holds", () => {
	// Act
	renderLine({
		entries: [
			SAVED,
			{
				...LOAD,
				values: LOAD.values.map((value, index) =>
					index === 0 ? Number.NaN : value,
				),
			},
		],
	});

	// Assert
	expect(
		screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent),
	).toEqual(["Load", "Saved"]);
});

test("axe finds nothing on a line with a band and a dashed entry", async () => {
	// Arrange
	const { container } = renderLine({
		entries: [LOAD, { ...SAVED, dashed: true }],
	});

	// Act
	const results = await axe.run(container);

	// Assert
	expect(results.violations).toEqual([]);
});
