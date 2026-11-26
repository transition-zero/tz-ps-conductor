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
import { pie, polar, radialArc } from "@tanstack/charts/polar";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scalePoint } from "@tanstack/charts/scales/point";
import type { ChartEntry } from "@/components/chart/types";

export interface PanelInput {
	entries: readonly ChartEntry[];
	labels: readonly string[];
	unit: string | null;
	yRange?: readonly [number, number];
	formatTick: (value: number) => string;
	formatValue: (value: number) => string;
}

interface Row {
	position: number;
	series: string;
	value: number;
	colour: string;
}

const MARGIN = { left: 48, right: 12, top: 24, bottom: 30 };
const AREA_OPACITY = 0.35;
const STACKED_AREA_OPACITY = 0.85;
const MAX_DOTS = 48;

const positionsOf = ({ labels }: PanelInput) => labels.map((_, index) => index);

function netRows({ entries }: PanelInput): Row[] {
	return entries.flatMap((entry, index) =>
		entry.values.map((value, position) => ({
			position,
			series: String(index),
			value: value + (entry.negative[position] ?? 0),
			colour: entry.colour,
		})),
	);
}

// A stack is split by sign: each entry's values below zero are a series of their own,
// so they stack under the axis.
function signedRows({ entries }: PanelInput): Row[] {
	return entries.flatMap((entry, index) => {
		const above = entry.values.map((value, position) => ({
			position,
			series: `${index}+`,
			value,
			colour: entry.colour,
		}));
		const below = entry.negative.map((value, position) => ({
			position,
			series: `${index}-`,
			value,
			colour: entry.colour,
		}));
		const drawn = (rows: Row[]) => rows.some((row) => row.value !== 0);
		return drawn(below) ? (drawn(above) ? [...above, ...below] : below) : above;
	});
}

function valueAxis(input: PanelInput, extent?: readonly [number, number]) {
	const domain = input.yRange ?? extent;
	return {
		scale: domain ? scaleLinear().domain([domain[0], domain[1]]) : scaleLinear,
		nice: !input.yRange,
		grid: true,
		axis: {
			line: false,
			ticks: { size: 0, format: input.formatTick },
		},
	} as const;
}

function positionAxis(input: PanelInput) {
	return {
		line: false,
		ticks: {
			size: 0,
			format: (position: number) => input.labels[position] ?? "",
		},
	} as const;
}

export function columnDefinition(input: PanelInput) {
	return defineChart({
		marks: [
			barY(netRows(input), {
				x: "position",
				y: "value",
				z: "series",
				fill: (row) => row.colour,
				layout: group({ padding: 0.1 }),
			}),
		],
		scales: {
			x: {
				scale: scaleBand<number>().domain(positionsOf(input)).padding(0.2),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
	});
}

export function stackedColumnDefinition(input: PanelInput) {
	return defineChart({
		marks: [
			barY(signedRows(input), {
				x: "position",
				y: "value",
				z: "series",
				fill: (row) => row.colour,
				layout: stack({ offset: "diverging" }),
			}),
		],
		scales: {
			x: {
				scale: scaleBand<number>().domain(positionsOf(input)).padding(0.2),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
	});
}

export function barDefinition(input: PanelInput) {
	const rows = signedRows(input);
	const totals = positionsOf(input).map((position) => {
		const at = rows.filter((row) => row.position === position);
		const total = at.reduce((sum, row) => sum + row.value, 0);
		const edge = total < 0 ? Math.min : Math.max;
		return {
			position,
			total,
			end: at.reduce((sum, row) => sum + edge(row.value, 0), 0),
		};
	});
	return defineChart({
		marks: [
			barX(rows, {
				x: "value",
				y: "position",
				z: "series",
				fill: (row) => row.colour,
				layout: stack({ offset: "diverging" }),
			}),
			text(input.entries.length > 0 ? totals : [], {
				x: "end",
				y: "position",
				text: (row) => input.formatValue(row.total),
				anchor: (row) => (row.total < 0 ? "end" : "start"),
				dx: (row) => (row.total < 0 ? -6 : 6),
				fill: "currentColor",
				fontSize: 11,
			}),
		],
		scales: {
			x: {
				scale: input.yRange
					? scaleLinear().domain([input.yRange[0], input.yRange[1]])
					: scaleLinear,
				nice: !input.yRange,
				grid: true,
				axis: {
					line: false,
					ticks: { size: 0, format: input.formatTick },
					label: input.unit ?? undefined,
				},
			},
			y: {
				scale: scaleBand<number>().domain(positionsOf(input)).padding(0.25),
				axis: positionAxis(input),
			},
		},
		margin: { top: MARGIN.top, bottom: MARGIN.bottom },
	});
}

export function lineDefinition(input: PanelInput) {
	return defineChart({
		marks: [
			lineY(netRows(input), {
				x: "position",
				y: "value",
				z: "series",
				stroke: (row) => row.colour,
				strokeWidth: 2,
				points: input.labels.length <= MAX_DOTS,
			}),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
	});
}

export function areaDefinition(input: PanelInput) {
	return defineChart({
		marks: [
			areaY(netRows(input), {
				x: "position",
				y2: "value",
				z: "series",
				fill: (row) => row.colour,
				fillOpacity: AREA_OPACITY,
			}),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
	});
}

export function stackedAreaDefinition(input: PanelInput) {
	return defineChart({
		marks: [
			areaY(signedRows(input), {
				x: "position",
				y: "value",
				z: "series",
				fill: (row) => row.colour,
				fillOpacity: STACKED_AREA_OPACITY,
				layout: stack({ offset: "diverging" }),
			}),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input),
		},
		margin: MARGIN,
	});
}

export function stackedLineDefinition(input: PanelInput) {
	const stacked = stackRowsY(signedRows(input), {
		x: "position",
		y: "value",
		z: "series",
		offset: "diverging",
	});
	// A line draws each layer's far edge from zero; it has no baseline of its own to
	// put zero in the domain.
	const edge = (row: (typeof stacked)[number]) =>
		row.value < 0 ? row.y1 : row.y2;
	const ends = stacked.map(edge);
	const extent =
		ends.length > 0
			? ([Math.min(0, ...ends), Math.max(0, ...ends)] as const)
			: undefined;
	return defineChart({
		marks: [
			lineY(stacked, {
				x: "x",
				y: edge,
				z: "z",
				stroke: (row) => row.colour,
				strokeWidth: 2,
			}),
		],
		scales: {
			x: {
				scale: scalePoint<number>().domain(positionsOf(input)),
				axis: positionAxis(input),
			},
			y: valueAxis(input, extent),
		},
		margin: MARGIN,
	});
}

export function pieTotals({ entries }: PanelInput) {
	return entries
		.map((entry) => ({
			label: entry.label,
			colour: entry.colour,
			value: Math.max(
				0,
				entry.values.reduce((sum, value) => sum + value, 0) +
					entry.negative.reduce((sum, value) => sum + value, 0),
			),
		}))
		.filter((slice) => slice.value > 0);
}

export function pieDefinition(input: PanelInput) {
	const slices = pie(pieTotals(input), {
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
						key: "label",
					}),
				],
				scales: { angle: null, radius: null },
			}),
		],
		scales: { x: null, y: null },
		guides: false,
	});
}
