import { fireEvent, screen } from "@testing-library/react";
import { onTestFinished } from "vitest";
import type { ChartEntry, ChartProps, ChartWindow } from "@/components/chart";

// jsdom has no layout, so a chart under test measures its plot from this rectangle to
// turn a pointer's client position into a position on the chart, its overview strip as
// `width` wide, and its readout card as `readoutHeight` tall.
export function stubPlotRect(
	width: number,
	height: number,
	readoutHeight = 0,
): void {
	const measure = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		if (this.matches('[data-slot="chart-overview"]')) {
			return new DOMRect(0, 0, width, 34);
		}
		if (this instanceof SVGSVGElement) return new DOMRect(0, 0, width, height);
		// A panel given no width measures the library's surface.
		if (this.matches(".ts-chart-surface"))
			return new DOMRect(0, 0, width, height);
		if (this.matches('[data-slot="chart-readout"]')) {
			return new DOMRect(0, 0, 240, readoutHeight);
		}
		return measure.call(this);
	};
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = measure;
	});
}

export const WIDTH = 600;
export const HEIGHT = 280;
export const COUNT = 48;
// A column chart's plot runs from 48px to 588px. Its band scale pads a fifth of a step
// before the first band, between bands and after the last, so a step is 540 / (n + 0.2)
// and a band 0.8 of a step.
export const SLOT = 540 / (COUNT + 0.2);
export const centre = (position: number) => 48 + SLOT * (position + 0.6);
// The strip is as wide as the stubbed plot, so each position is 12.5px of it.
export const STRIP_SLOT = WIDTH / COUNT;

export const HOURS = {
	kind: "time",
	snapshots: Array.from({ length: COUNT }, (_, index) => ({
		index,
		label: `2011-01-0${1 + Math.floor(index / 24)} ${String(index % 24).padStart(2, "0")}:00`,
	})),
} as const;

export const WIND: ChartEntry = {
	label: "Wind",
	colour: "#3b6fd6",
	values: Array.from({ length: COUNT }, (_, index) => 1000 + index),
	negative: Array.from({ length: COUNT }, () => 0),
};

export const CHART: ChartProps = {
	type: "column",
	title: "Dispatch",
	entries: [WIND],
	positions: HOURS,
	unit: "MW",
	width: WIDTH,
	height: HEIGHT,
	silhouette: WIND.values,
};

export function plot() {
	return screen.getByRole("img", { name: "Dispatch" });
}

export function columns() {
	return plot().querySelectorAll(`rect[fill="${WIND.colour}"]`).length;
}

// Inside the plot, which runs from 24px to 250px down.
export const Y = 120;

export function drag(from: number, to: number, at = centre) {
	fireEvent.pointerDown(plot(), { clientX: at(from), clientY: Y, button: 0 });
	fireEvent.pointerMove(plot(), { clientX: at(to), clientY: Y });
	fireEvent.pointerUp(plot(), { clientX: at(to), clientY: Y });
}

export function click(position: number) {
	fireEvent.pointerDown(plot(), {
		clientX: centre(position),
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerUp(plot(), { clientX: centre(position), clientY: Y });
}

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

function pickDay(value: string, side: 0 | 1) {
	const [year = "", month = "", day = ""] = value.slice(0, 10).split("-");
	const name = new RegExp(
		`, ${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`,
	);
	const find = () =>
		screen
			.queryAllByRole("button", { name })
			.find((button) => !button.hasAttribute("disabled"));
	if (!find()) {
		const years = screen.queryAllByRole("combobox", { name: "Year" });
		if (years[side]) fireEvent.change(years[side], { target: { value: year } });
		const months = screen.getAllByRole("combobox", { name: "Month" });
		fireEvent.change(months[side] as HTMLElement, {
			target: { value: String(Number(month) - 1) },
		});
	}
	const button = find();
	if (!button) throw new Error(`${value} is not a day the calendars offer`);
	fireEvent.click(button);
}

function setTime(label: string, value: string) {
	const input = screen.queryByLabelText(label);
	const time = value.slice(11);
	if (!input || !time || (input as HTMLInputElement).value === time) return;
	fireEvent.change(input, { target: { value: time } });
	fireEvent.blur(input);
}

/** Picks the window `from` to `to`, such as `2011-01-01T02:00`, in an open time window popover. */
export function setWindow(from: string, to: string) {
	pickDay(from, 0);
	pickDay(to, 1);
	setTime("From time", from);
	setTime("To time", to);
}

export function handles() {
	const [start, end] = screen.getAllByRole("slider");
	if (!start || !end) throw new Error("the strip has two handles");
	return { start, end };
}

export const DAYS = 3;
export const PERIOD = HOURS.snapshots
	.concat(
		Array.from({ length: 24 }, (_, hour) => ({
			index: 48 + hour,
			label: `2011-01-03 ${String(hour).padStart(2, "0")}:00`,
		})),
	)
	.map(({ label }) => label);
export const BUCKETS = {
	kind: "time",
	snapshots: [0, 24, 48].map((index) => ({
		index,
		label: `2011-01-0${1 + index / 24}`,
	})),
} as const;
const BUCKET_SLOT = 540 / 3.2;
export const bucketCentre = (position: number) =>
	48 + BUCKET_SLOT * (position + 0.6);

export function bucketProps(
	onWindowChange: (window: ChartWindow | null) => void,
): Partial<ChartProps> {
	return {
		positions: BUCKETS,
		period: PERIOD,
		entries: [{ ...WIND, values: [1, 2, 3], negative: [0, 0, 0] }],
		silhouette: PERIOD.map((_, index) => index),
		onWindowChange,
	};
}
