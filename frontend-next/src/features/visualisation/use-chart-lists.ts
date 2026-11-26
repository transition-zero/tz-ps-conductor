import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import type { ChartSettings } from "@/features/visualisation/utils";

type Lists = Record<string, Record<string, ChartSettings[]>>;

export const useChartLists = create<{ lists: Lists }>()(
	persist(() => ({ lists: {} as Lists }), {
		name: "conductor:chart-lists",
		version: 1,
	}),
);

const NO_CHARTS: readonly ChartSettings[] = [];

const own = <T>(record: Record<string, T> | undefined, key: string) =>
	record && Object.hasOwn(record, key) ? record[key] : undefined;

const defaultsFor = (framework: string) =>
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
		(state) => own(own(state.lists, project), name) ?? defaultsFor(framework),
	);
}

function write(
	{ project, name, framework }: Owner,
	change: (charts: readonly ChartSettings[]) => ChartSettings[],
) {
	useChartLists.setState(({ lists }) => {
		const networks = own(lists, project);
		return {
			lists: {
				...lists,
				[project]: {
					...networks,
					[name]: change(own(networks, name) ?? defaultsFor(framework)),
				},
			},
		};
	});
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

/** Puts a default chart's options and long x axis back; its width stays. */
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

export function moveChartList(project: string, from: string, to: string) {
	useChartLists.setState(({ lists }) => {
		const networks = own(lists, project);
		const list = own(networks, from);
		if (!networks || !list) return { lists };
		const { [from]: _, ...rest } = networks;
		return { lists: { ...lists, [project]: { ...rest, [to]: list } } };
	});
}

export function moveProjectChartLists(from: string, to: string) {
	useChartLists.setState(({ lists }) => {
		const networks = own(lists, from);
		if (!networks) return { lists };
		const { [from]: _, ...rest } = lists;
		return { lists: { ...rest, [to]: networks } };
	});
}
