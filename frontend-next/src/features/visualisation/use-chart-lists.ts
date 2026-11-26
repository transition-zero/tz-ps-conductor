import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import type { ChartSettings } from "@/features/visualisation/utils";

type Lists = Record<string, Record<string, ChartSettings[]>>;

export const useChartLists = create<{ lists: Lists }>()(
	persist(() => ({ lists: {} as Lists }), {
		name: "conductor:chart-lists",
		version: 1,
		// shortcut: the chart system takes no starting window, so a saved one could not be
		// drawn; persist it once `Chart` accepts one.
		partialize: ({ lists }) => ({
			lists: Object.fromEntries(
				Object.entries(lists).map(([project, networks]) => [
					project,
					Object.fromEntries(
						Object.entries(networks).map(([name, charts]) => [
							name,
							charts.map((chart) => ({ ...chart, window: null })),
						]),
					),
				]),
			),
		}),
	}),
);

// One array, so a selector that falls back to it returns the same value each time.
const NO_CHARTS: readonly ChartSettings[] = [];

export const defaultsFor = (framework: string): readonly ChartSettings[] =>
	framework.toLowerCase() === "pypsa" ? DEFAULT_CHARTS : NO_CHARTS;

interface Owner {
	project: string;
	name: string;
	framework: string;
}

/** A network's card list: the one saved in this browser, or its framework's defaults. */
export function useChartList({
	project,
	name,
	framework,
}: Owner): readonly ChartSettings[] {
	return useChartLists(
		(state) => state.lists[project]?.[name] ?? defaultsFor(framework),
	);
}

function write(
	{ project, name, framework }: Owner,
	change: (charts: readonly ChartSettings[]) => ChartSettings[],
) {
	useChartLists.setState(({ lists }) => ({
		lists: {
			...lists,
			[project]: {
				...lists[project],
				[name]: change(lists[project]?.[name] ?? defaultsFor(framework)),
			},
		},
	}));
}

export function updateChart(
	owner: Owner,
	id: string,
	change: Partial<ChartSettings>,
) {
	write(owner, (charts) =>
		charts.map((chart) => (chart.id === id ? { ...chart, ...change } : chart)),
	);
}

const BLANK: Omit<ChartSettings, "id"> = {
	preset: null,
	result: false,
	componentType: "",
	value: null,
	x: "component",
	colour: null,
	facet: null,
	aggregate: "sum",
	resolution: "automatic",
	type: "column",
	width: "full",
	window: null,
	xLimit: "largest",
};

/** Ends the list with a blank card, and returns its id. */
export function addChart(owner: Owner): string {
	const id = crypto.randomUUID();
	write(owner, (charts) => [...charts, { ...BLANK, id }]);
	return id;
}

/** Inserts a copy directly below, with no preset behind it. */
export function duplicateChart(owner: Owner, id: string) {
	write(owner, (charts) =>
		charts.flatMap((chart) =>
			chart.id === id
				? [chart, { ...chart, id: crypto.randomUUID(), preset: null }]
				: [chart],
		),
	);
}

export function removeChart(owner: Owner, id: string) {
	write(owner, (charts) => charts.filter((chart) => chart.id !== id));
}

/** Puts `id` where `to` is, so a card hidden between them keeps its place. */
export function moveChart(owner: Owner, id: string, to: string) {
	write(owner, (charts) => {
		const from = charts.findIndex((chart) => chart.id === id);
		const index = charts.findIndex((chart) => chart.id === to);
		const moved = charts[from];
		if (!moved || index < 0) return [...charts];
		const next = charts.filter((chart) => chart.id !== id);
		next.splice(index, 0, moved);
		return next;
	});
}

/** Adds back each default chart the list no longer holds, and keeps every other card. */
export function restoreDefaultCharts(owner: Owner) {
	write(owner, (charts) => [
		...charts,
		...defaultsFor(owner.framework).filter(
			({ id }) => !charts.some((chart) => chart.id === id),
		),
	]);
}

/** Puts a default chart's options, window and long x axis back; its width stays. */
export function resetChart(owner: Owner, id: string) {
	write(owner, (charts) =>
		charts.map((chart) => {
			const preset = DEFAULT_CHARTS.find(({ id }) => id === chart.preset);
			return chart.id === id && preset
				? { ...preset, id: chart.id, width: chart.width }
				: chart;
		}),
	);
}

/** After a rename, a list follows its network unless the new name already has one. */
export function moveChartList(project: string, from: string, to: string) {
	useChartLists.setState(({ lists }) => {
		const networks = lists[project];
		const list = networks?.[from];
		if (!networks || !list || networks[to]) return { lists };
		const { [from]: _, ...rest } = networks;
		return { lists: { ...lists, [project]: { ...rest, [to]: list } } };
	});
}

export function moveProjectChartLists(from: string, to: string) {
	useChartLists.setState(({ lists }) => {
		const networks = lists[from];
		if (!networks || lists[to]) return { lists };
		const { [from]: _, ...rest } = lists;
		return { lists: { ...rest, [to]: networks } };
	});
}
