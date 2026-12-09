import axe from "axe-core";
import { expect, test, vi } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	ChartStoreContext,
	createChartStore,
	type PlotRect,
	POSITION_LABEL_ROOM,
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
	act,
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	within,
} from "@/test/render";

const SPIKE = 30;
const LOWER = Array.from({ length: COUNT }, () => 5);
const UPPER = Array.from({ length: COUNT }, (_, index) =>
	index === SPIKE ? 400 : 20 + index,
);
const LOAD: ChartEntry = {
	label: "Load",
	colour: "#3b6fd6",
	values: Array.from({ length: COUNT }, () => 10),
	negative: [],
	band: { lower: LOWER, upper: UPPER },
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
const numbersIn = (path: Element | null | undefined) =>
	((path?.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
const pointsIn = (path: Element | null | undefined) =>
	numbersIn(path).length / 2;
const swatchOf = (name: string) =>
	screen.getByRole("button", { name }).querySelector("span");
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
					entries: [
						{
							...SAVED,
							values: SAVED.values.map((value, index) =>
								index === 0 ? Number.NaN : value,
							),
						},
					],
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

test("a value whose part below zero is not a number leaves the shared y-axis alone", () => {
	// Act
	renderLine({
		entries: [LOAD, SAVED],
		facets: {
			panels: [
				{ title: "North", entries: [{ ...LOAD, band: undefined }] },
				{
					title: "South",
					entries: [
						{
							...SAVED,
							values: SAVED.values.map((value, index) =>
								index === 0 ? 1_000_000 : value,
							),
							negative: SAVED.values.map((_, index) =>
								index === 0 ? Number.NaN : 0,
							),
						},
					],
				},
			],
			total: 2,
		},
	});

	// Assert
	const south = screen.getByRole("img", { name: "Dispatch: South" });
	expect(
		[...south.querySelectorAll("text")].map((text) => text.textContent),
	).not.toContain("1M");
});

test("band and reference values past the last position are left out", () => {
	// Act
	renderLine({
		positions: { kind: "groups", names: ["a", "b", "c"] },
		entries: [
			{
				...SAVED,
				values: [1, 2, 3],
				band: { lower: [0, 0, 0, 0], upper: [5, 5, 5, 900] },
				reference: [1, 1, 1, 800],
			},
		],
	});

	// Assert
	expect(ticks()).not.toContain("800");
	expect(
		linesOf(SAVED.colour)
			.concat(bandOf(SAVED.colour) ?? [])
			.some((path) => path.getAttribute("d")?.includes("NaN")),
	).toBe(false);
});

test("values past the last group are left out of every panel's value axis", () => {
	// Arrange
	const past = { ...SAVED, band: undefined, values: [1, 2, 3, 900] };

	// Act
	renderLine({
		positions: { kind: "groups", names: ["a", "b", "c"] },
		entries: [past, { ...LOAD, band: undefined, values: [1, 2, 3] }],
		facets: {
			panels: [
				{ title: "North", entries: [past] },
				{
					title: "South",
					entries: [{ ...LOAD, band: undefined, values: [1, 2, 3] }],
				},
			],
			total: 2,
		},
	});

	// Assert
	for (const name of ["Dispatch: North", "Dispatch: South"])
		expect(
			[...screen.getByRole("img", { name }).querySelectorAll("text")].map(
				(text) => text.textContent,
			),
		).not.toContain("800");
});

test("a value past the last group is left out of a single panel's value axis", () => {
	// Act
	renderLine({
		positions: { kind: "groups", names: ["a", "b", "c"] },
		entries: [{ ...SAVED, values: [1, 2, 3, 900] }],
	});

	// Assert
	expect(ticks()).not.toContain("800");
});

test("a stale hover in the store is cleared when the chart mounts, and stays cleared when positions grow", () => {
	// Arrange
	const store = createChartStore();
	store.getState().hover(5);
	const onHover = vi.fn<(position: number | null) => void>();
	const chart = (positions: ChartProps["positions"]) => (
		<ChartStoreContext value={store}>
			<Chart
				type="line"
				title="Dispatch"
				entries={[{ ...LOAD, band: undefined }]}
				positions={positions}
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
				onHover={onHover}
			/>
		</ChartStoreContext>
	);
	stubPlotRect(WIDTH, HEIGHT);

	// Act
	const { rerender } = render(
		chart({ kind: "time", snapshots: HOURS.snapshots.slice(0, 2) }),
	);

	// Assert
	expect(store.getState().hovered).toBeNull();

	// Act
	rerender(chart(HOURS));

	// Assert
	expect(store.getState().hovered).toBeNull();
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(onHover).not.toHaveBeenCalledWith(5);
});

test("a long last label is cut on the axis, so the plot keeps all but the label room, and the readout gives it whole", async () => {
	// Arrange
	const long = "a label far longer than any the axis has room for at its end";
	let rect: PlotRect | undefined;

	// Act
	renderLine({
		positions: { kind: "groups", names: ["a", "b", long] },
		entries: [{ ...SAVED, values: [1, 2, 3] }],
		onPlot: (next) => {
			rect = next;
		},
	});
	plot().focus();
	await userEvent.keyboard("{ArrowRight}{ArrowRight}");

	// Assert
	expect((rect?.x ?? 0) + (rect?.width ?? 0)).toBeGreaterThanOrEqual(
		WIDTH - POSITION_LABEL_ROOM,
	);
	expect(ticks()).not.toContain(long);
	expect(ticks().some((tick) => tick?.includes("…"))).toBe(true);
	expect(
		within(screen.getByRole("status")).getByText(long),
	).toBeInTheDocument();
});

test.each([
	["East Asian", "風力発電".repeat(8)],
	["wide Latin", "W".repeat(40)],
])("a last label of %s characters is cut to the same room", (_, wide) => {
	// Arrange
	let rect: PlotRect | undefined;

	// Act
	renderLine({
		positions: { kind: "groups", names: ["a", "b", wide] },
		entries: [{ ...SAVED, values: [1, 2, 3] }],
		onPlot: (next) => {
			rect = next;
		},
	});

	// Assert
	expect((rect?.x ?? 0) + (rect?.width ?? 0)).toBeGreaterThanOrEqual(
		WIDTH - POSITION_LABEL_ROOM,
	);
	expect(ticks().some((tick) => tick?.includes("…"))).toBe(true);
});

test.each(["stacked-area", "stacked-column"] as const)(
	"a %s over groups draws nothing past the last group",
	(type) => {
		// Act
		renderLine({
			type,
			positions: { kind: "groups", names: ["a", "b", "c"] },
			entries: [
				{ ...SAVED, values: [1, 2, 3, 900], negative: [0, 0, 0, -900] },
			],
		});

		// Assert
		expect(ticks()).not.toContain("800");
		expect(ticks()).not.toContain("-800");
		const shapes = [...plot().querySelectorAll("path, rect")].map((shape) =>
			[
				shape.getAttribute("d"),
				shape.getAttribute("x"),
				shape.getAttribute("y"),
				shape.getAttribute("height"),
			].join(" "),
		);
		expect(shapes.some((shape) => shape.includes("NaN"))).toBe(false);
		expect(
			plot().querySelectorAll(`[fill="${SAVED.colour}"]`).length,
		).toBeLessThanOrEqual(type === "stacked-column" ? 6 : 2);
	},
);

test.each([-1, 0.5])(
	"a hover of %s in the store is cleared when the chart mounts",
	(position) => {
		// Arrange
		const store = createChartStore();
		store.getState().hover(position);
		const onHover = vi.fn<(position: number | null) => void>();
		stubPlotRect(WIDTH, HEIGHT);

		// Act
		render(
			<ChartStoreContext value={store}>
				<Chart
					type="line"
					title="Dispatch"
					entries={[{ ...LOAD, band: undefined }]}
					positions={HOURS}
					unit="MW"
					width={WIDTH}
					height={HEIGHT}
					onHover={onHover}
				/>
			</ChartStoreContext>,
		);

		// Assert
		expect(store.getState().hovered).toBeNull();
		expect(onHover).not.toHaveBeenCalledWith(position);
	},
);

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
	expect(ticks()).not.toContain("400");
	expect(ticks()).toContain("40");
	expect(ticks()).not.toContain("60");
});

test("a spike inside the time window still shows in the band", () => {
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
	drag(25, 40, at);

	// Assert
	expect(ticks()).toContain("400");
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
	expect(swatchOf("Saved")).toHaveStyle({ borderTopStyle: "dashed" });
	expect(swatchOf("Load")).not.toHaveStyle({ borderTopStyle: "dashed" });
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

test("values that are not finite leave the value axis whole", () => {
	// Act
	renderLine({
		entries: [
			{
				...LOAD,
				values: LOAD.values.map((value, index) =>
					index === 1
						? Number.POSITIVE_INFINITY
						: index === 2
							? Number.NEGATIVE_INFINITY
							: index === 3
								? Number.NaN
								: value,
				),
				band: {
					lower: LOWER.map((value, index) =>
						index === 5 ? Number.NEGATIVE_INFINITY : value,
					),
					upper: UPPER.map((value, index) =>
						index === 6 ? Number.POSITIVE_INFINITY : value,
					),
				},
			},
		],
	});

	// Assert
	expect(ticks()).toContain("400");
});

test("a dashed line draws under a solid one", () => {
	// Act
	renderLine({
		entries: [LOAD, { ...SAVED, values: LOAD.values, dashed: true }],
	});

	// Assert
	const [solid] = linesOf(LOAD.colour);
	const [dashed] = linesOf(SAVED.colour);
	if (!solid || !dashed) throw new Error("both lines are drawn");
	expect(
		dashed.compareDocumentPosition(solid) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("a band at a position with no neighbours draws from its lower to its upper value", () => {
	// Act
	renderLine({
		entries: [
			{
				...LOAD,
				values: LOAD.values.map((value, index) =>
					index === SPIKE ? value : Number.NaN,
				),
				band: {
					lower: LOWER.map((value, index) =>
						index === SPIKE ? value : Number.NaN,
					),
					upper: UPPER.map((value, index) =>
						index === SPIKE ? value : Number.NaN,
					),
				},
			},
		],
	});

	// Assert
	const spans = linesOf(LOAD.colour).map((path) => {
		const ys = numbersIn(path).filter((_, index) => index % 2 === 1);
		return Math.max(...ys) - Math.min(...ys);
	});
	expect(Math.max(...spans)).toBeGreaterThan(100);
});

test("a chart other than a line leaves a band out of its shared value axis", () => {
	// Act
	renderLine({
		type: "area",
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
	).not.toContain("400");
});

test("a hidden dashed entry's swatch is as hollow as a hidden solid one's", async () => {
	// Arrange
	renderLine({ entries: [LOAD, { ...SAVED, dashed: true }] });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Saved" }));
	await userEvent.click(screen.getByRole("button", { name: "Load" }));

	// Assert
	expect(swatchOf("Saved")?.className).toBe(swatchOf("Load")?.className);
	expect(swatchOf("Saved")?.style.backgroundColor).toBe("transparent");
});

test("a lone value on a line of more than 48 positions draws a marker", () => {
	// Arrange
	const snapshots = Array.from({ length: 50 }, (_, index) => ({
		index,
		label: `2011-01-0${1 + Math.floor(index / 24)} ${String(index % 24).padStart(2, "0")}:00`,
	}));

	// Act
	renderLine({
		positions: { kind: "time", snapshots },
		entries: [
			{
				...SAVED,
				values: snapshots.map(({ index }) => (index === 20 ? 8 : Number.NaN)),
			},
		],
	});

	// Assert
	expect(
		plot().querySelectorAll(`circle[fill="${SAVED.colour}"]`),
	).toHaveLength(1);
});

test("a dashed entry on a chart other than a line keeps a box swatch", () => {
	// Act
	renderLine({ type: "column", entries: [LOAD, { ...SAVED, dashed: true }] });

	// Assert
	expect(swatchOf("Saved")).not.toHaveStyle({ borderTopStyle: "dashed" });
	expect(swatchOf("Saved")?.className).toBe(swatchOf("Load")?.className);
});

test("onHover reports null when the chart unmounts while hovered", async () => {
	// Arrange
	const user = userEvent.setup();
	const onHover = vi.fn<(position: number | null) => void>();
	const { unmount } = renderLine({ onHover });
	plot().focus();
	await user.keyboard("{ArrowRight}");
	expect(onHover).toHaveBeenLastCalledWith(1);

	// Act
	unmount();

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(null);
});

test("an entry's id keeps it hidden when its label changes", async () => {
	// Arrange
	const { rerender } = renderLine({
		entries: [{ ...LOAD, id: "z1" }, SAVED],
	});
	await userEvent.click(screen.getByRole("button", { name: "Load" }));

	// Act
	rerender(
		<Chart
			type="line"
			title="Dispatch"
			entries={[{ ...LOAD, id: "z1", label: "Draft" }, SAVED]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
		/>,
	);

	// Assert
	expect(screen.getByRole("button", { name: "Draft" })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	expect(bandOf(LOAD.colour)).toBeNull();
});

test("entries with one label and different ids hide apart", async () => {
	// Arrange
	renderLine({
		entries: [
			{ ...LOAD, id: "a" },
			{ ...SAVED, id: "b", label: "Load" },
		],
	});
	const [first] = screen.getAllByRole("button", { name: "Load" });

	// Act
	await userEvent.click(first as HTMLElement);

	// Assert
	expect(
		screen
			.getAllByRole("button", { name: "Load" })
			.map((button) => button.getAttribute("aria-pressed")),
	).toEqual(["false", "true"]);
});

test("an entry's readout values stand in for its values in the readout, its line unbroken", async () => {
	// Arrange
	const user = userEvent.setup();
	renderLine({
		entries: [
			LOAD,
			{
				...SAVED,
				readoutValues: SAVED.values.map((_, index) =>
					index === 1 ? Number.NaN : 3,
				),
			},
		],
	});
	plot().focus();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	const rows = () =>
		within(screen.getByRole("status"))
			.getAllByRole("listitem")
			.map((row) => row.textContent);
	expect(rows()).toEqual(["Load10MW"]);
	expect(linesOf(SAVED.colour)).toHaveLength(1);

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(rows()).toEqual(["Load10MW", "Saved3MW"]);
});

const REFERENCE = SAVED.values.map((_, index) =>
	index >= 10 && index <= 12 ? 400 : Number.NaN,
);

test("an entry's reference draws dashed in its colour under its line, on the value axis, with no legend entry of its own", () => {
	// Act
	renderLine({
		entries: [
			{ ...LOAD, band: undefined },
			{ ...SAVED, reference: REFERENCE },
		],
	});

	// Assert
	const paths = linesOf(SAVED.colour);
	const dashed = paths.filter((path) => path.getAttribute("stroke-dasharray"));
	const solid = paths.filter((path) => !path.getAttribute("stroke-dasharray"));
	expect(dashed).toHaveLength(1);
	expect(solid).toHaveLength(1);
	expect(
		(dashed[0] as Element).compareDocumentPosition(solid[0] as Element) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(ticks()).toContain("400");
	expect(
		screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent),
	).toEqual(["Load", "Saved"]);
});

test("an entry's reference hides with it and follows the time window", async () => {
	// Arrange
	let rect: PlotRect | undefined;
	renderLine({
		entries: [
			{ ...LOAD, band: undefined },
			{ ...SAVED, reference: REFERENCE },
		],
		onPlot: (next) => {
			rect = next;
		},
	});
	const at = (position: number) =>
		(rect?.x ?? 0) + ((rect?.width ?? 0) * (position - 0.4)) / (COUNT - 1);

	// Act
	drag(20, 40, at);

	// Assert
	expect(
		linesOf(SAVED.colour).filter((path) =>
			path.getAttribute("stroke-dasharray"),
		),
	).toHaveLength(0);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Saved" }));

	// Assert
	expect(linesOf(SAVED.colour)).toHaveLength(0);
});

test("a lone reference value draws a dot beneath the entry's line", () => {
	// Arrange
	const snapshots = Array.from({ length: 50 }, (_, index) => ({
		index,
		label: `2011-01-0${1 + Math.floor(index / 24)} ${String(index % 24).padStart(2, "0")}:00`,
	}));

	// Act
	renderLine({
		positions: { kind: "time", snapshots },
		entries: [
			{
				...SAVED,
				values: snapshots.map(() => 8),
				reference: snapshots.map(({ index }) =>
					index === 20 ? 3 : Number.NaN,
				),
			},
		],
	});

	// Assert
	const dots = plot().querySelectorAll(`circle[fill="${SAVED.colour}"]`);
	expect(dots).toHaveLength(1);
	const [line] = linesOf(SAVED.colour).filter(
		(path) => !path.getAttribute("stroke-dasharray"),
	);
	expect(
		(dots[0] as Element).compareDocumentPosition(line as Element) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("a chart that unmounts under a shared store leaves no hover for the next one", async () => {
	// Arrange
	const user = userEvent.setup();
	const store = createChartStore();
	const onHover = vi.fn<(position: number | null) => void>();
	const chart = (
		<Chart
			type="line"
			title="Dispatch"
			entries={[LOAD]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			onHover={onHover}
		/>
	);
	stubPlotRect(WIDTH, HEIGHT);
	const { rerender } = render(
		<ChartStoreContext value={store}>{chart}</ChartStoreContext>,
	);
	plot().focus();
	await user.keyboard("{ArrowRight}");
	expect(store.getState().hovered).toBe(1);

	// Act
	rerender(<ChartStoreContext value={store}>{null}</ChartStoreContext>);

	// Assert
	expect(store.getState().hovered).toBeNull();

	// Act
	onHover.mockClear();
	rerender(<ChartStoreContext value={store}>{chart}</ChartStoreContext>);

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(onHover).not.toHaveBeenCalledWith(1);
});

test("a hover set on the store leaves with the chart that unmounts", () => {
	// Arrange
	const store = createChartStore();
	stubPlotRect(WIDTH, HEIGHT);
	const { rerender } = render(
		<ChartStoreContext value={store}>
			<Chart
				type="line"
				title="Dispatch"
				entries={[LOAD]}
				positions={HOURS}
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
			/>
		</ChartStoreContext>,
	);
	act(() => store.getState().hover(5));

	// Act
	rerender(<ChartStoreContext value={store}>{null}</ChartStoreContext>);

	// Assert
	expect(store.getState().hovered).toBeNull();
});

test("positions that shrink under the hover clear it", async () => {
	// Arrange
	const onHover = vi.fn<(position: number | null) => void>();
	const props = {
		type: "line" as const,
		title: "Dispatch",
		entries: [LOAD],
		unit: "MW",
		width: WIDTH,
		height: HEIGHT,
		onHover,
	};
	const store = createChartStore();
	stubPlotRect(WIDTH, HEIGHT);
	const { rerender } = render(
		<ChartStoreContext value={store}>
			<Chart {...props} positions={HOURS} />
		</ChartStoreContext>,
	);
	plot().focus();
	await userEvent.keyboard(`{ArrowRight>${COUNT - 1}/}`);
	expect(onHover).toHaveBeenLastCalledWith(COUNT - 1);

	// Act
	rerender(
		<ChartStoreContext value={store}>
			<Chart
				{...props}
				entries={[{ ...LOAD, values: [10, 10], band: undefined }]}
				positions={{ kind: "time", snapshots: HOURS.snapshots.slice(0, 2) }}
			/>
		</ChartStoreContext>,
	);

	// Assert
	expect(store.getState().hovered).toBeNull();
	expect(onHover).toHaveBeenLastCalledWith(null);
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("a pointer over a gap hovers the gap, and the readout leaves the missing value out", () => {
	// Arrange
	let rect: PlotRect | undefined;
	const onHover = vi.fn<(position: number | null) => void>();
	renderLine({
		entries: [
			{
				...SAVED,
				values: SAVED.values.map((value, index) =>
					index === 10 ? Number.NaN : value,
				),
			},
		],
		onHover,
		onPlot: (next) => {
			rect = next;
		},
	});
	const at = (position: number) =>
		(rect?.x ?? 0) + ((rect?.width ?? 0) * position) / (COUNT - 1);

	// Act
	fireEvent.pointerMove(plot(), { clientX: at(10), clientY: 120 });

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(10);
	expect(within(screen.getByRole("status")).queryAllByRole("listitem")).toEqual(
		[],
	);
});

test("a pointer over a line denser than its plot lands on a position the line kept, so its dot shows", () => {
	// Arrange
	const count = 2000;
	let rect: PlotRect | undefined;
	renderLine({
		entries: [
			{
				...SAVED,
				values: Array.from({ length: count }, (_, hour) => Math.sin(hour)),
			},
		],
		positions: {
			kind: "time",
			snapshots: Array.from({ length: count }, (_, index) => ({
				index,
				label: new Date(Date.UTC(2011, 0, 1) + index * 3_600_000)
					.toISOString()
					.slice(0, 16)
					.replace("T", " "),
			})),
		},
		onPlot: (next) => {
			rect = next;
		},
	});
	const dotShown = () =>
		document.querySelectorAll("svg[aria-hidden] circle").length > 0;

	// Act
	const shown = Array.from({ length: 20 }, (_, step) => {
		fireEvent.pointerMove(plot(), {
			clientX: (rect?.x ?? 0) + ((rect?.width ?? 0) * (step + 0.5)) / 20,
			clientY: 120,
		});
		return dotShown();
	});

	// Assert
	expect(shown.filter(Boolean).length).toBe(20);
});

test("readout values stand in for an entry's values and its part below zero", async () => {
	// Arrange
	const user = userEvent.setup();
	renderLine({
		entries: [
			LOAD,
			{
				...SAVED,
				negative: SAVED.values.map(() => -5),
				readoutValues: SAVED.values.map(() => 3),
			},
		],
	});
	plot().focus();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(
		within(screen.getByRole("status"))
			.getAllByRole("listitem")
			.map((row) => row.textContent),
	).toEqual(["Load10MW", "Saved3MW"]);
});

test("a pie's slices, total and shares count only the numbers each entry holds", () => {
	// Act
	renderLine({
		type: "pie",
		entries: [
			{ ...LOAD, band: undefined, values: [10, Number.NaN], negative: [] },
			{ ...SAVED, values: [10, 10], negative: [] },
		],
		positions: { kind: "groups", names: ["a", "b"] },
	});

	// Assert
	expect(plot().querySelector(`path[fill="${LOAD.colour}"]`)).not.toBeNull();
	expect(plot().querySelector(`path[fill="${SAVED.colour}"]`)).not.toBeNull();
	expect(screen.getByText("30")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Load", description: "33.3%" }),
	).toBeInTheDocument();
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

const shadeBox = () =>
	document.querySelector<HTMLElement>("[data-slot=chart-shade]");

function renderShaded(shade: ChartProps["shade"], store = createChartStore()) {
	let rect: PlotRect | undefined;
	stubPlotRect(WIDTH, HEIGHT);
	const view = render(
		<ChartStoreContext value={store}>
			<Chart
				type="line"
				title="Dispatch"
				entries={[LOAD]}
				positions={HOURS}
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
				shade={shade}
				onPlot={(plot) => {
					rect = plot;
				}}
			/>
		</ChartStoreContext>,
	);
	const plotRect = () => {
		if (!rect) throw new Error("the plot is drawn");
		return rect;
	};
	return { ...view, plotRect };
}

const spanOf = (box: HTMLElement | null) => ({
	left: Number.parseFloat(box?.style.left ?? "NaN"),
	width: Number.parseFloat(box?.style.width ?? "NaN"),
});

test("a shade draws behind the lines, the plot's height, from its first snapshot to the one after its last", () => {
	// Arrange
	const { plotRect } = renderShaded({ from: 10, to: 20 });
	const rect = plotRect();
	const step = rect.width / (COUNT - 1);

	// Act
	const box = shadeBox();

	// Assert
	expect(spanOf(box).left).toBeCloseTo(rect.x + 10 * step);
	expect(spanOf(box).width).toBeCloseTo(10 * step);
	expect(box?.style.top).toBe(`${rect.y}px`);
	expect(box?.style.height).toBe(`${rect.height}px`);
	const panel = document.querySelector("[data-slot=chart-panel]");
	if (!box || !panel) throw new Error("the shade and the panel are drawn");
	expect(
		box.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("a shade that runs past the last position ends at the plot's edge, as wide as its snapshots", () => {
	// Arrange
	const { plotRect, rerender } = renderShaded({ from: COUNT - 1, to: COUNT });
	const rect = plotRect();
	const step = rect.width / (COUNT - 1);
	const last = spanOf(shadeBox());

	// Act
	rerender(
		<ChartStoreContext value={createChartStore()}>
			<Chart
				type="line"
				title="Dispatch"
				entries={[LOAD]}
				positions={HOURS}
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
				shade={{ from: COUNT - 2, to: COUNT }}
			/>
		</ChartStoreContext>,
	);
	const lastTwo = spanOf(shadeBox());

	// Assert
	expect(last.left + last.width).toBeCloseTo(rect.x + rect.width);
	expect(last.width).toBeCloseTo(step);
	expect(lastTwo.left + lastTwo.width).toBeCloseTo(rect.x + rect.width);
	expect(lastTwo.width).toBeCloseTo(2 * step);
});

test("zooming keeps a shade on its snapshots, and one outside the window draws nothing", () => {
	// Arrange
	const store = createChartStore();
	const { plotRect } = renderShaded({ from: 30, to: 32 }, store);

	// Act
	act(() => store.getState().zoom({ offset: 20, length: 20 }));

	// Assert
	const rect = plotRect();
	const step = rect.width / 19;
	expect(spanOf(shadeBox()).left).toBeCloseTo(rect.x + 10 * step);
	expect(spanOf(shadeBox()).width).toBeCloseTo(2 * step);

	// Act
	act(() => store.getState().zoom({ offset: 0, length: 20 }));

	// Assert
	expect(shadeBox()).toBeNull();
});

test("a shade on the last snapshot of a window that holds only its own positions is one step wide", () => {
	// Arrange
	const store = createChartStore();
	act(() => store.getState().zoom({ offset: 20, length: 20 }));
	let rect: PlotRect | undefined;
	stubPlotRect(WIDTH, HEIGHT);
	render(
		<ChartStoreContext value={store}>
			<Chart
				type="line"
				title="Dispatch"
				entries={[
					{ ...LOAD, values: LOAD.values.slice(20, 40), band: undefined },
				]}
				positions={{ kind: "time", snapshots: HOURS.snapshots.slice(20, 40) }}
				period={HOURS.snapshots.map(({ label }) => label)}
				timeWindowControl={false}
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
				shade={{ from: 39, to: 40 }}
				onPlot={(plot) => {
					rect = plot;
				}}
			/>
		</ChartStoreContext>,
	);
	if (!rect) throw new Error("the plot is drawn");

	// Act
	const box = spanOf(shadeBox());

	// Assert
	expect(box.width).toBeCloseTo(rect.width / 19);
	expect(box.left + box.width).toBeCloseTo(rect.x + rect.width);
});
