import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SETTLE_MS } from "@/features/product-tips/track-settled";
import type {
	Card,
	MetricCard,
	TableCard,
} from "@/features/visualisation/model";
import {
	trackCardEdited,
	trackChartEdited,
} from "@/features/visualisation/track-cards";
import { startUserpilot } from "@/test/usage-events";

const FORMULA = {
	id: "f1",
	name: "p_nom",
	expression: "Generator.p_nom",
	unit: null,
};

const METRIC: MetricCard = {
	kind: "metric",
	id: "m1",
	cols: 3,
	rows: 2,
	label: "Capacity",
	trend: false,
	source: {
		kind: "formula",
		component_type: "Generator",
		value: FORMULA,
		aggregate: "sum",
		filter: null,
	},
};

const TABLE: TableCard = {
	kind: "table",
	id: "t1",
	cols: 12,
	rows: 6,
	title: null,
	component_type: "Generator",
	group_by: "carrier",
	columns: [FORMULA],
	sort: null,
	total: false,
	filter: null,
};

let track: ReturnType<typeof startUserpilot>;

beforeEach(() => {
	vi.useFakeTimers();
	track = startUserpilot();
});

afterEach(() => {
	vi.useRealTimers();
});

function edited() {
	vi.advanceTimersByTime(SETTLE_MS);
	return track.mock.calls;
}

test.each([
	[{ componentType: "Bus", value: null, x: "component" }, "component_type"],
	[{ value: FORMULA, result: true, x: "time" }, "value"],
	[{ result: true }, "source"],
	[{ x: "carrier", colour: null }, "x_axis"],
	[{ colour: "bus", facet: null }, "colour"],
	[{ type: "stacked-area" as const, x: "time" }, "chart_type"],
	[{ xLimit: "all" as const }, "x_limit"],
	[{ resolution: "daily" as const }, "resolution"],
])("a chart change %j sends card_edited %s", (change, what) => {
	// Act
	trackChartEdited(change);

	// Assert
	expect(edited()).toEqual([["card_edited", { kind: "chart", what }]]);
});

test("a chart change only of its size sends nothing", () => {
	// Act
	trackChartEdited({ cols: 6, rows: 4 });

	// Assert
	expect(edited()).toEqual([]);
});

test.each<[string, Card, Card, string | undefined]>([
	[
		"a metric's run fact",
		METRIC,
		{ ...METRIC, source: { kind: "run_fact", name: "objective" } },
		"source",
	],
	[
		"a metric's aggregate, with the label it follows",
		METRIC,
		{
			...METRIC,
			label: "Average capacity",
			source: { ...METRIC.source, aggregate: "mean" } as MetricCard["source"],
		},
		"aggregate",
	],
	["a metric's typed label", METRIC, { ...METRIC, label: "Mine" }, "label"],
	["a metric's trend", METRIC, { ...METRIC, trend: true }, undefined],
	["a table's columns", TABLE, { ...TABLE, columns: [] }, "columns"],
	[
		"a table's type",
		TABLE,
		{ ...TABLE, component_type: "Bus", columns: [] },
		"component_type",
	],
	["a table's rows", TABLE, { ...TABLE, group_by: "bus" }, undefined],
	[
		"a Markdown card's text",
		{ kind: "markdown", id: "d1", cols: 6, rows: 2, markdown: "a" },
		{ kind: "markdown", id: "d1", cols: 6, rows: 2, markdown: "ab" },
		"text",
	],
])("a change to %s sends card_edited %s", (_, before, after, what) => {
	// Act
	trackCardEdited(before, after);

	// Assert
	expect(edited()).toEqual(
		what === undefined ? [] : [["card_edited", { kind: after.kind, what }]],
	);
});

test("a run of edits sends card_edited once it settles, naming the last", () => {
	// Act
	trackChartEdited({ aggregate: "mean" });
	trackChartEdited({ facet: "bus" });

	// Assert
	expect(edited()).toEqual([["card_edited", { kind: "chart", what: "facet" }]]);
});
