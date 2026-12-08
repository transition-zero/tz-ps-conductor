import type {
	ChartFocusGroupContext,
	ChartFocusResolveContext,
	ChartPoint,
	ChartValue,
} from "@tanstack/charts";
import {
	areaY,
	barX,
	barY,
	defineChart,
	group,
	lineY,
	stack,
	stackRowsY,
	text,
} from "@tanstack/charts";
import { canvasChartRenderer } from "@tanstack/charts/canvas";
import { crosshair } from "@tanstack/charts/crosshair";
import {
	type ChartCursorController,
	cursorHost,
} from "@tanstack/charts/cursor";
import { focusGroupX, focusGroupY } from "@tanstack/charts/focus";
import { treemap } from "@tanstack/charts/hierarchy/treemap";
import { pie, polar, radialArc } from "@tanstack/charts/polar";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scalePoint } from "@tanstack/charts/scales/point";
import { m4Positions, seriesValues } from "@/components/chart/m4";
import { finiteSum } from "@/components/chart/range";
import { entryId } from "@/components/chart/store";
import type {
	ChartEntry,
	ChartPositions,
	ChartType,
} from "@/components/chart/types";

export interface PanelInput {
	entries: readonly ChartEntry[];
	labels: readonly string[];
	unit: string | null;
	yRange?: readonly [number, number];
	yTicks?: readonly number[];
	labelRoom?: readonly [number, number];
	/** Leaves the value axis's labels to the caller, which pins them under a scrolling plot. */
	pinAxis?: boolean;
	formatTick: (value: number, step?: number) => string;
	formatValue: (value: number) => string;
	cursor: ChartCursorController<number, number>;
	/** The plot's width in pixels, which a line denser than it is thinned to; 0 before it is measured. */
	columns: number;
	/** The whole chart's width in pixels; 0 before it is measured. */
	width: number;
	height: number;
	measureText: MeasureText;
}

interface Row {
	position: number;
	entry: number;
	series: string;
	value: number;
	colour: string;
}

/** The room left of a plot for the value axis, in pixels. */
export const VALUE_AXIS_ROOM = 48;
/** The room right of a plot, in pixels: a point scale's last label ends at the plot's edge. */
export const POSITION_LABEL_ROOM = 12;
export const MARGIN = {
	left: VALUE_AXIS_ROOM,
	right: POSITION_LABEL_ROOM,
	top: 24,
	bottom: 30,
};
// shortcut: a bar's value label is taken as this many pixels per character at 11px,
// to leave room for it on either side; measure the text if a label still overlaps.
const LABEL_GLYPH_WIDTH = 6.6;
const LABEL_GAP = 6;
/** A band scale's padding over time, as a fraction of a step, before, between and after the bands. */
export const BAND_PADDING = 0.2;
const TICK_PADDING = 4;
// ~160px at 11px
const MAX_LABEL_EMS = 14.5;
const MAX_SLANTED_LABEL = 110;
const LABEL_SPACING = 4;
const SLANTED_STRIP_SHARE = 0.4;
const SLANTED_STRIP_GAP = 10;
export const AREA_OPACITY = 0.35;
const STACKED_AREA_OPACITY = 0.85;
const BAND_OPACITY = 0.17;
const ISOLATED_BAND_OPACITY = 0.5;
const ISOLATED_BAND_WIDTH = 2;
const DASH = "3 3";
const DASHED_WIDTH = 1.5;
const MAX_DOTS = 48;
export const DIMMED_OPACITY = 0.35;
/** Above this many bars, a column chart paints its bars on a canvas; its axes stay SVG. */
export const CANVAS_BARS = 5000;

const rendererFor = (rows: readonly Row[]) =>
	rows.length > CANVAS_BARS ? { renderer: canvasChartRenderer } : {};

const positionsOf = ({ labels }: PanelInput) => labels.map((_, index) => index);

// The arrow keys step from the point each position leads with in navigation order, and
// start over from the first position when the focused point is another one. So the
// pointer focuses that same point, whichever entry is nearest.
function leadingWithNavigation(strategy: typeof focusGroupX) {
	function lead<D, X extends ChartValue, Y extends ChartValue>(
		group: ChartPoint<D, X, Y>[],
	) {
		const [first] = strategy.navigation(group);
		return first ? [first, ...group.filter((point) => point !== first)] : group;
	}
	return {
		resolve<D, X extends ChartValue, Y extends ChartValue>(
			points: readonly ChartPoint<D, X, Y>[],
			context: ChartFocusResolveContext,
		) {
			return lead(strategy.resolve(points, context));
		},
		group<D, X extends ChartValue, Y extends ChartValue>(
			points: readonly ChartPoint<D, X, Y>[],
			context: ChartFocusGroupContext<D, X, Y>,
		) {
			return lead(strategy.group(points, context));
		},
		navigation: strategy.navigation,
	};
}

const FOCUS_X = leadingWithNavigation(focusGroupX);
const FOCUS_Y = leadingWithNavigation(focusGroupY);

// The shared cursor carries the hovered position, from the pointer or the arrow keys,
// in and out of the chart. Our own readout and dots replace the focus ring.
function interaction(input: PanelInput, axis: "x" | "y" = "x") {
	return {
		cursor: {
			use: cursorHost,
			controller: input.cursor,
			mode: "focus",
			match: axis,
		},
		focus: axis === "x" ? FOCUS_X : FOCUS_Y,
		maxFocusDistance: Number.POSITIVE_INFINITY,
		focusRing: false,
	} as const;
}

const DIMMED = [
	{ when: { focus: "unmatched" }, style: { fillOpacity: DIMMED_OPACITY } },
] as const;

// Every row, net or signed, stops at the last position: a value past it has nowhere to
// draw, so it is left out of the marks and the value axis alike.
function netRows({ entries, labels }: PanelInput): Row[] {
	return entries.flatMap((entry, index) =>
		Array.from(
			{
				length: Math.min(
					labels.length,
					Math.max(entry.values.length, entry.negative.length),
				),
			},
			(_, position) => ({
				position,
				entry: index,
				series: String(index),
				value: (entry.values[position] ?? 0) + (entry.negative[position] ?? 0),
				colour: entry.colours?.[position] ?? entry.colour,
			}),
		),
	);
}

// A stack is split by sign: each entry's values below zero are a series of their own,
// so they stack under the axis.
function signedRows({
	entries,
	labels,
}: Pick<PanelInput, "entries" | "labels">): Row[] {
	return entries.flatMap((entry, index) => {
		const above = entry.values
			.slice(0, labels.length)
			.map((value, position) => ({
				position,
				entry: index,
				series: `${index}+`,
				value,
				colour: entry.colours?.[position] ?? entry.colour,
			}));
		const below = entry.negative
			.slice(0, labels.length)
			.map((value, position) => ({
				position,
				entry: index,
				series: `${index}-`,
				value,
				colour: entry.colours?.[position] ?? entry.colour,
			}));
		const drawn = (rows: Row[]) => rows.some((row) => row.value !== 0);
		return drawn(below) ? (drawn(above) ? [...above, ...below] : below) : above;
	});
}

// Undefined when every value is zero, so the scale keeps its own domain.
function extentOf(values: Iterable<number>): [number, number] | undefined {
	let low = 0;
	let high = 0;
	for (const value of values) {
		if (!Number.isFinite(value)) continue;
		if (value < low) low = value;
		if (value > high) high = value;
	}
	return low === high ? undefined : [low, high];
}

// A line denser than its plot keeps only the positions M4 picks for its width. Each is
// a real snapshot, so the pointer and the readout land on values as modelled.
function thinned<R extends { position: number }>(
	rows: readonly R[],
	kept: Set<number> | undefined,
): readonly R[] {
	return kept ? rows.filter((row) => kept.has(row.position)) : rows;
}

// Each series keeps its own positions, as nothing stacks on it.
function thinnedEach(rows: readonly Row[], columns: number): readonly Row[] {
	const kept = new Map(
		[...seriesValues(rows, (row) => row.value)].map(([series, values]) => [
			series,
			m4Positions([values], columns),
		]),
	);
	return rows.filter((row) => kept.get(row.series)?.has(row.position) ?? true);
}

type LinearScale = ReturnType<typeof scaleLinear>;

// The axis takes its labels from the scale's tickFormat when no format is given, and
// only the scale knows the step between its ticks. The library copies the scale, so
// the copy keeps the format.
function steppedTicks(
	scale: LinearScale,
	format: (value: number, step: number) => string,
): LinearScale {
	const copy = scale.copy.bind(scale);
	return Object.assign(scale, {
		copy: () => steppedTicks(copy(), format),
		tickFormat: (count?: number) => {
			const [first = 0, second = first + 1] = scale.ticks(count);
			return (value: number) => format(value, second - first);
		},
	});
}

function valueAxis(
	input: PanelInput,
	extent?: readonly [number, number],
	label?: string,
) {
	const first = input.yTicks?.[0];
	const last = input.yTicks?.at(-1);
	const domain =
		first !== undefined && last !== undefined
			? ([first, last] as const)
			: (input.yRange ?? extent);
	const scale = () => {
		const linear = scaleLinear();
		return steppedTicks(
			domain ? linear.domain([domain[0], domain[1]]) : linear,
			input.formatTick,
		);
	};
	return {
		scale: domain ? scale() : scale,
		nice: !input.yRange && !input.yTicks,
		grid: true,
		axis: {
			line: false,
			ticks: { size: 0, values: input.yTicks },
			tickLabels: { opacity: 1 },
			label: label ? { text: label, opacity: 1 } : undefined,
		},
	} as const;
}

// TanStack draws ticks at 10px on a chart under 360px wide, else 11px.
const tickFontSize = (width: number) => (width < 360 ? 10 : 11);

// A band scale's last label is end-anchored only where, centred, it would spill past the card.
function spillsPastCard(label: string, fontSize: number, bandwidth: number) {
	const half = (labelEms(shortLabel(label)) * fontSize) / 2;
	const outerPadding = (BAND_PADDING * bandwidth) / (1 - BAND_PADDING);
	return half > bandwidth / 2 + outerPadding + POSITION_LABEL_ROOM;
}

export interface TextSize {
	width: number;
	height: number;
	/** How far the painted text reaches left of its centre, as TanStack centres a label. */
	left: number;
}

export type MeasureText = (text: string, fontSize: number) => TextSize;

export const estimateText: MeasureText = (text, fontSize) => {
	const width = labelEms(text) * fontSize;
	return { width, height: fontSize, left: width / 2 };
};

let canvas: CanvasRenderingContext2D | null | undefined;

/**
 * Measures text as @tanstack/charts 1.5.0 dom-text's createDomTextMeasurer does: its
 * painted bounds in `element`'s computed font, or the library's estimate without a canvas.
 */
// shortcut: font-stretch is left at normal, which the app never changes; set it as
// dom-text does if a chart ever takes a condensed or expanded font.
export function measureTextIn(element: Element | null): MeasureText {
	const view = element?.ownerDocument.defaultView;
	if (!element || !view?.CanvasRenderingContext2D) return estimateText;
	if (canvas === undefined)
		canvas = element.ownerDocument.createElement("canvas").getContext("2d");
	const context = canvas;
	if (!context) return estimateText;
	const style = view.getComputedStyle(element);
	const letterSpacing = `${Number.parseFloat(style.letterSpacing) || 0}px`;
	const paintedSize = (text: string, fontSize: number): TextSize => {
		context.font = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;
		context.letterSpacing = letterSpacing;
		context.textAlign = "center";
		const measured = context.measureText(text);
		const width =
			measured.actualBoundingBoxLeft + measured.actualBoundingBoxRight;
		const height =
			measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent;
		if (!Number.isFinite(width) || width <= 0)
			return {
				width: measured.width,
				height: fontSize,
				left: measured.width / 2,
			};
		return {
			width,
			height: Number.isFinite(height) && height > 0 ? height : fontSize,
			left: measured.actualBoundingBoxLeft,
		};
	};
	const sizes = new Map<string, TextSize>();
	return (text, fontSize) => {
		const key = `${fontSize}\0${text}`;
		const known = sizes.get(key);
		if (known) return known;
		const size = paintedSize(text, fontSize);
		sizes.set(key, size);
		return size;
	};
}

// The longest middle cut that measures within room, keeping at least a character
// either side of the ellipsis.
function cutTo(
	label: string,
	room: number,
	fontSize: number,
	measure: MeasureText,
) {
	const fits = (text: string) => measure(text, fontSize).width <= room;
	if (fits(label)) return label;
	const characters = [...label];
	const cut = (kept: number) =>
		`${characters.slice(0, Math.ceil(kept / 2)).join("")}…${characters
			.slice(characters.length - Math.floor(kept / 2))
			.join("")}`;
	let low = 2;
	let high = characters.length - 1;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (fits(cut(middle))) low = middle;
		else high = middle - 1;
	}
	return cut(low);
}

interface SlantedLabels {
	texts: readonly string[];
	shown: readonly number[];
	/** The bottom margin that holds the longest label, in pixels. */
	strip: number;
}

/**
 * The category labels of a column chart turned 45°, or undefined while they fit level.
 *
 * The strip is sized from every label, not only those shown, and takes at most 40% of
 * the chart's height.
 */
function slantedLabels(
	labels: readonly string[],
	width: number,
	height: number,
	measure: MeasureText,
): SlantedLabels | undefined {
	const count = labels.length;
	if (count < 2 || width <= 0) return undefined;
	const fontSize = tickFontSize(width);
	const step = (width - MARGIN.left - MARGIN.right) / (count + BAND_PADDING);
	const bandwidth = step * (1 - BAND_PADDING);
	const centre = (index: number) =>
		MARGIN.left + step * (BAND_PADDING + index) + bandwidth / 2;
	const level = labels.map((label, index) => {
		const { width: labelWidth, left } = measure(shortLabel(label), fontSize);
		const end =
			index === count - 1 && spillsPastCard(label, fontSize, bandwidth);
		const start = centre(index) - (end ? labelWidth : left);
		return { start, end: start + labelWidth };
	});
	const overlaps = level.some(
		(label, index) =>
			index > 0 && (level[index - 1]?.end ?? 0) + LABEL_GAP > label.start,
	);
	if (!overlaps) return undefined;

	const lineHeight = Math.round(fontSize * 1.25);
	const cap = Math.min(
		MAX_SLANTED_LABEL,
		(SLANTED_STRIP_SHARE * height - SLANTED_STRIP_GAP) / Math.SQRT1_2 -
			lineHeight,
	);
	// A label ends under its bar, so the room left of that bar is all it has.
	const texts = labels.map((label, index) =>
		cutTo(
			label,
			Math.min(cap, centre(index) / Math.SQRT1_2 - lineHeight),
			fontSize,
			measure,
		),
	);
	const widest = texts.reduce(
		(most, text) => Math.max(most, measure(text, fontSize).width),
		0,
	);
	const tallest = texts.reduce(
		(most, text) => Math.max(most, measure(text, fontSize).height),
		0,
	);
	// Turned 45°, neighbours sit a step × √½ apart across their lines.
	const every = Math.ceil((tallest + LABEL_SPACING) / Math.SQRT1_2 / step);
	const gaps = Math.max(1, Math.floor((count - 1) / every));
	const shown = Array.from({ length: gaps + 1 }, (_, gap) =>
		Math.round((gap * (count - 1)) / gaps),
	);
	return {
		texts,
		shown,
		strip: (widest + lineHeight) * Math.SQRT1_2 + SLANTED_STRIP_GAP,
	};
}

/** What slanted labels add under the plot, which may be less than nothing, or undefined while they are level. */
export function slantedLabelRoom(
	type: ChartType,
	positions: ChartPositions,
	width: number,
	height: number,
	measure: MeasureText,
) {
	if (
		(type !== "column" && type !== "stacked-column") ||
		positions.kind !== "groups"
	)
		return undefined;
	const slanted = slantedLabels(positions.names, width, height, measure);
	return slanted && slanted.strip - MARGIN.bottom;
}

/** `slantedLabelRoom` of the chart drawn in `content`, at its drawn width and in its font. */
export function slantedLabelRoomIn(
	content: Element,
	type: ChartType,
	positions: ChartPositions,
	height: number,
) {
	const panel = content.querySelector<HTMLElement>('[data-slot="chart-panel"]');
	const width = Number(panel?.dataset.width ?? 0);
	return width
		? (slantedLabelRoom(type, positions, width, height, measureTextIn(panel)) ??
				0)
		: 0;
}

function slantedAxis(slanted: SlantedLabels) {
	return {
		line: false,
		ticks: {
			size: 0,
			padding: TICK_PADDING,
			values: slanted.shown,
			format: (position: number) => slanted.texts[position] ?? "",
		},
		// TanStack's thinning tests a turned label by its upright bounds, far wider than the text.
		tickLabels: { opacity: 1, rotate: -45, thin: false },
	} as const;
}

function positionAxis(input: PanelInput, padding = TICK_PADDING) {
	const last = input.labels.length - 1;
	return {
		line: false,
		ticks: {
			size: 0,
			padding,
			format: (position: number) => shortLabel(input.labels[position] ?? ""),
		},
		tickLabels: {
			opacity: 1,
			thin: { priority: "ends", minGap: LABEL_GAP },
			anchor: ({ value, bandwidth }: { value: number; bandwidth: number }) => {
				if (!last || (value !== 0 && value !== last)) return undefined;
				// A point scale puts its end labels on the plot's edges.
				if (!bandwidth)
					return value === 0 ? ("start" as const) : ("end" as const);
				// The value axis leaves a band scale's first label room.
				if (value === 0) return undefined;
				return spillsPastCard(
					input.labels[value] ?? "",
					tickFontSize(input.width),
					bandwidth,
				)
					? ("end" as const)
					: undefined;
			},
		},
	} as const;
}

function categoryAxis(input: PanelInput, categories: boolean) {
	const slanted = categories
		? slantedLabels(input.labels, input.width, input.height, input.measureText)
		: undefined;
	return {
		axis: slanted ? slantedAxis(slanted) : positionAxis(input),
		margin: slanted ? { ...MARGIN, bottom: slanted.strip } : MARGIN,
	};
}

// Mirrors @tanstack/charts 1.5.0 guide-layout's estimateCharacterWidth, the library's
// estimate where it cannot measure text, in ems.
function emWidth(character: string): number {
	if (/\s/u.test(character)) return 0.33;
	if (/[\u0300-\u036f]/u.test(character)) return 0;
	if (/[ilI1|!.,:;'`]/u.test(character)) return 0.28;
	if (/[mwMW@#%&]/u.test(character)) return 0.9;
	if (/[A-Z]/u.test(character)) return 0.64;
	if (/[0-9]/u.test(character)) return 0.56;
	if ((character.codePointAt(0) ?? 0) > 127) return 1;
	return 0.54;
}

const labelEms = (label: string) =>
	[...label].reduce((sum, character) => sum + emWidth(character), 0);

function shortLabel(label: string) {
	const characters = [...label];
	if (labelEms(label) <= MAX_LABEL_EMS) return label;
	const half = (MAX_LABEL_EMS - emWidth("…")) / 2;
	const fits = (from: string[]) => {
		let used = 0;
		let count = 0;
		for (const character of from) {
			if (used + emWidth(character) > half) break;
			used += emWidth(character);
			count += 1;
		}
		return count;
	};
	const head = characters.slice(0, fits(characters)).join("");
	const tail = characters
		.slice(characters.length - fits([...characters].reverse()))
		.join("");
	return `${head}…${tail}`;
}

export function columnDefinition(input: PanelInput, categories = false) {
	const { axis, margin } = categoryAxis(input, categories);
	const rows = netRows(input);
	return defineChart({
		marks: [
			barY(rows, {
				...rendererFor(rows),
				x: "position",
				y: "value",
				z: "series",
				fill: (row) => row.colour,
				states: DIMMED,
				layout: group({ padding: 0.1 }),
			}),
		],
		scales: {
			x: {
				scale: scaleBand<number>()
					.domain(positionsOf(input))
					.padding(BAND_PADDING),
				axis,
			},
			y: valueAxis(input),
		},
		margin,
		...interaction(input),
	});
}

export function stackedColumnDefinition(input: PanelInput, categories = false) {
	const { axis, margin } = categoryAxis(input, categories);
	const rows = signedRows(input);
	return defineChart({
		marks: [
			barY(rows, {
				...rendererFor(rows),
				x: "position",
				y: "value",
				z: "series",
				fill: (row) => row.colour,
				states: DIMMED,
				layout: stack({ offset: "diverging" }),
			}),
		],
		scales: {
			x: {
				scale: scaleBand<number>()
					.domain(positionsOf(input))
					.padding(BAND_PADDING),
				axis,
			},
			y: valueAxis(input),
		},
		margin,
		...interaction(input),
	});
}

function barTotals(rows: readonly Row[], labels: readonly string[]) {
	const above = labels.map(() => 0);
	const below = labels.map(() => 0);
	for (const row of rows) {
		const sums = row.value > 0 ? above : below;
		sums[row.position] = (sums[row.position] ?? 0) + row.value;
	}
	// A row with no part drawn prints no total; one whose parts cancel out prints 0.
	const totals = labels.flatMap((_, position) => {
		const up = above[position] ?? 0;
		const down = below[position] ?? 0;
		if (up === 0 && down === 0) return [];
		const total = up + down;
		return [{ position, total, end: total < 0 ? down : up }];
	});
	return { above, below, totals };
}

/** The room a bar chart over groups leaves for its totals, left of zero and right of it. */
export function barLabelRoom(
	input: Pick<PanelInput, "entries" | "labels" | "formatValue">,
): readonly [number, number] {
	return labelRoomOf(
		barTotals(signedRows(input), input.labels).totals,
		input.formatValue,
	);
}

function labelRoomOf(
	totals: readonly { total: number }[],
	formatValue: (value: number) => string,
): readonly [number, number] {
	const room = (below: boolean) => {
		const widest = Math.max(
			0,
			...totals
				.filter((row) => row.total < 0 === below)
				.map((row) => formatValue(row.total).length),
		);
		return widest > 0 ? widest * LABEL_GLYPH_WIDTH + LABEL_GAP : 0;
	};
	return [room(true), room(false)];
}

const PINNED_BOTTOM = 4;

function pinnedAxis(axis: ReturnType<typeof valueAxis>) {
	return { ...axis, axis: { ...axis.axis, tickLabels: { opacity: 0 } } };
}

export function barDefinition(input: PanelInput) {
	const rows = signedRows(input);
	const { above, below, totals } = barTotals(rows, input.labels);
	const extent = extentOf([...above, ...below]);
	const [left, right] =
		input.labelRoom ?? labelRoomOf(totals, input.formatValue);
	return defineChart({
		marks: [
			barX(rows, {
				x: "value",
				y: "position",
				z: "series",
				fill: (row) => row.colour,
				states: DIMMED,
				layout: stack({ offset: "diverging" }),
			}),
			text(totals, {
				x: "end",
				y: "position",
				text: (row) => input.formatValue(row.total),
				anchor: (row) => (row.total < 0 ? "end" : "start"),
				dx: (row) => (row.total < 0 ? -LABEL_GAP : LABEL_GAP),
				fill: "currentColor",
				fontSize: 11,
			}),
		],
		scales: {
			x: input.pinAxis
				? pinnedAxis(valueAxis(input, extent))
				: valueAxis(input, extent, input.unit ?? undefined),
			y: {
				scale: scaleBand<number>().domain(positionsOf(input)).padding(0.25),
				// A label below zero prints left of its bar, where the group names are.
				axis: positionAxis(input, TICK_PADDING + left),
			},
		},
		margin: {
			top: MARGIN.top,
			right: Math.max(MARGIN.right, right),
			...(input.pinAxis && { bottom: PINNED_BOTTOM }),
		},
		...interaction(input, "y"),
	});
}

// No `value`, so the hover dots pass a band by.
function bandRows({ entries, labels }: PanelInput) {
	return entries.flatMap((entry, index) =>
		(entry.band?.lower ?? [])
			.slice(0, labels.length)
			.map((lower, position) => ({
				position,
				series: String(index),
				lower,
				upper: entry.band?.upper[position] ?? lower,
				colour: entry.colour,
			})),
	);
}

type BandRow = ReturnType<typeof bandRows>[number];

// An area has no width at a position whose neighbours have no band, so such a position
// draws its band as a rule from lower to upper.
function isolatedBands(bands: readonly BandRow[]) {
	const drawn = (row: BandRow | undefined, series: string) =>
		row?.series === series &&
		Number.isFinite(row.lower) &&
		Number.isFinite(row.upper);
	return bands.flatMap((row, index) =>
		drawn(row, row.series) &&
		!drawn(bands[index - 1], row.series) &&
		!drawn(bands[index + 1], row.series)
			? [
					{ ...row, series: `${row.series}:${row.position}`, edge: row.lower },
					{ ...row, series: `${row.series}:${row.position}`, edge: row.upper },
				]
			: [],
	);
}

// No `value`, so the hover dots pass a reference by.
function referenceRows({ entries, labels }: PanelInput) {
	return entries.flatMap((entry, index) =>
		(entry.reference ?? [])
			.slice(0, labels.length)
			.map((reference, position) => ({
				position,
				series: `${index}:reference`,
				reference,
				colour: entry.colour,
			})),
	);
}

// A value with no value either side draws no line, so it takes a dot where its line
// draws none.
function isolatedPoints<
	T extends { position: number; series: string; colour: string },
>(rows: readonly T[], yOf: (row: T) => number) {
	const drawn = (row: T | undefined, series: string) =>
		row?.series === series && Number.isFinite(yOf(row));
	return rows.flatMap((row, index) =>
		drawn(row, row.series) &&
		!drawn(rows[index - 1], row.series) &&
		!drawn(rows[index + 1], row.series)
			? [
					{
						position: row.position,
						series: `${row.series}:${row.position}`,
						marker: yOf(row),
						colour: row.colour,
					},
				]
			: [],
	);
}

function markers(points: ReturnType<typeof isolatedPoints>) {
	return lineY(points, {
		x: "position",
		y: "marker",
		z: "series",
		stroke: (row) => row.colour,
		points: true,
	});
}

function gapsOf(input: PanelInput, rows: readonly Row[]): number[] {
	const held = new Set(
		rows.flatMap((row) => (Number.isFinite(row.value) ? [row.position] : [])),
	);
	return positionsOf(input).filter((position) => !held.has(position));
}

export function lineDefinition(input: PanelInput) {
	const rows = netRows(input);
	const thinned = thinnedEach(rows, input.columns);
	const bands = bandRows(input);
	const references = referenceRows(input);
	const isDashed = (row: Row) => input.entries[row.entry]?.dashed === true;
	const line = (lines: readonly Row[], dashed: boolean) =>
		lineY(lines, {
			x: "position",
			y: "value",
			z: "series",
			stroke: (row) => row.colour,
			strokeWidth: dashed ? DASHED_WIDTH : 2,
			strokeDasharray: dashed ? DASH : undefined,
			points: input.labels.length <= MAX_DOTS,
		});
	return defineChart({
		marks: [
			areaY(bands, {
				x: "position",
				y1: "lower",
				y2: "upper",
				z: "series",
				fill: (row) => row.colour,
				fillOpacity: BAND_OPACITY,
			}),
			lineY(isolatedBands(bands), {
				x: "position",
				y: "edge",
				z: "series",
				stroke: (row) => row.colour,
				strokeOpacity: ISOLATED_BAND_OPACITY,
				strokeWidth: ISOLATED_BAND_WIDTH,
			}),
			lineY(references, {
				x: "position",
				y: "reference",
				z: "series",
				stroke: (row) => row.colour,
				strokeWidth: DASHED_WIDTH,
				strokeDasharray: DASH,
			}),
			markers(isolatedPoints(references, (row) => row.reference)),
			line(thinned.filter(isDashed), true),
			line(
				thinned.filter((row) => !isDashed(row)),
				false,
			),
			markers(
				input.labels.length > MAX_DOTS
					? isolatedPoints(rows, (row) => row.value)
					: [],
			),
			// A focus point where no line holds a value, so a pointer over a gap hovers the
			// gap, not the value beside it. One at every position would undo the thinning.
			lineY(
				gapsOf(input, rows).map((position) => ({ position, anchor: 0 })),
				{ x: "position", y: "anchor", stroke: "transparent", strokeWidth: 0 },
			),
			crosshair({ y: false }),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(
				input,
				extentOf([
					...rows.map((row) => row.value),
					...bands.flatMap((band) => [band.lower, band.upper]),
					...references.map((row) => row.reference),
				]),
			),
		},
		margin: MARGIN,
		...interaction(input),
	});
}

export function areaDefinition(input: PanelInput) {
	const rows = netRows(input);
	return defineChart({
		marks: [
			areaY(thinnedEach(rows, input.columns), {
				x: "position",
				y2: "value",
				z: "series",
				fill: (row) => row.colour,
				fillOpacity: AREA_OPACITY,
			}),
			lineY(input.labels.length === 1 ? rows : [], {
				x: "position",
				y: "value",
				z: "series",
				stroke: (row) => row.colour,
				points: true,
			}),
			crosshair({ y: false }),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
		...interaction(input),
	});
}

export function stackedAreaDefinition(input: PanelInput) {
	const rows = signedRows(input);
	// Thinned on the layers' edges, so every layer keeps the same positions.
	const series = [
		...seriesValues(stackedEdges(input), (row) => row.edge).values(),
	];
	return defineChart({
		marks: [
			areaY(thinned(rows, m4Positions(series, input.columns)), {
				x: "position",
				y: "value",
				z: "series",
				fill: (row) => row.colour,
				fillOpacity: STACKED_AREA_OPACITY,
				layout: stack({ offset: "diverging" }),
			}),
			lineY(input.labels.length === 1 ? stackedEdges(input) : [], {
				x: "position",
				y: "edge",
				z: "series",
				stroke: (row) => row.colour,
				points: true,
			}),
			crosshair({ y: false }),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
		...interaction(input),
	});
}

// A stacked line draws each layer's far edge from zero.
function stackedEdges(input: PanelInput) {
	return stackRowsY(signedRows(input), {
		x: "position",
		y: "value",
		z: "series",
		offset: "diverging",
	}).map((row) => ({ ...row, edge: row.value < 0 ? row.y1 : row.y2 }));
}

export function stackedLineDefinition(input: PanelInput) {
	const edges = stackedEdges(input);
	// A line has no baseline of its own to put zero in the domain.
	const extent = extentOf(edges.map((row) => row.edge));
	const series = [...seriesValues(edges, (row) => row.edge).values()];
	return defineChart({
		marks: [
			lineY(thinned(edges, m4Positions(series, input.columns)), {
				x: "position",
				y: "edge",
				z: "series",
				stroke: (row) => row.colour,
				strokeWidth: 2,
				points: input.labels.length === 1,
			}),
			crosshair({ y: false }),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input, extent),
		},
		margin: MARGIN,
		...interaction(input),
	});
}

export function shareTotals({ entries }: PanelInput) {
	const seen = new Map<string, number>();
	return entries
		.map((entry, index) => {
			const id = entryId(entry);
			const repeat = seen.get(id) ?? 0;
			seen.set(id, repeat + 1);
			return {
				entry: index,
				// A treemap path segment: never empty, free of its delimiter, unique when labels repeat.
				key: `${encodeURIComponent(id)}~${repeat}`,
				colour: entry.colour,
				value: Math.max(0, finiteSum(entry.values) + finiteSum(entry.negative)),
			};
		})
		.filter((slice) => slice.value > 0);
}

export function pieDefinition(input: PanelInput) {
	const slices = pie(shareTotals(input), {
		value: "value",
		orderBy: "value",
		order: "descending",
	});
	return defineChart({
		marks: [
			polar({
				marks: [
					radialArc(slices, {
						innerRadius: ({ radius }) => radius * 0.55,
						fill: (slice) => slice.colour,
						key: "entry",
						states: DIMMED,
					}),
				],
				scales: { angle: null, radius: null },
			}),
		],
		scales: { x: null, y: null },
		guides: false,
		focusRing: false,
	});
}

export function treemapDefinition(input: PanelInput) {
	const tiles = shareTotals(input).sort((a, b) => b.value - a.value);
	return defineChart({
		// The library throws on a treemap of no tiles, as when every entry is hidden.
		marks:
			tiles.length > 0
				? [
						// Keyed by the entry, so focus stays on its tile when others come or go.
						treemap(tiles, {
							path: (tile) => `all/${tile.key}`,
							value: "value",
							fill: (node) => node.data?.colour ?? "",
							// The library's inset: wider gaps paint a small share's narrow tile empty.
							inset: 0.75,
							radius: 3,
							states: DIMMED,
						}),
					]
				: [],
		scales: { x: null, y: null },
		guides: false,
		focusRing: false,
	});
}
