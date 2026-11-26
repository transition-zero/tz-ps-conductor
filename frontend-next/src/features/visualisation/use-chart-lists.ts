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

const defaultsFor = (framework: string): readonly ChartSettings[] =>
	framework.toLowerCase() === "pypsa" ? DEFAULT_CHARTS : [];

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
