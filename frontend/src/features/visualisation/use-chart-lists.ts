import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_CHARTS, NO_FILTER } from "@/features/visualisation/constants";
import type { ChartSettings } from "@/features/visualisation/utils";
import { toast } from "@/ui/toast";

type Lists = Record<string, Record<string, ChartSettings[]>>;

// `unsaved`: this tab holds a change the browser refused, which a re-read would drop.
export const useChartLists = create<{ lists: Lists; unsaved: boolean }>()(
	persist(() => ({ lists: {} as Lists, unsaved: false as boolean }), {
		name: "conductor:chart-lists",
		version: 3,
		partialize: ({ lists }) => ({ lists }),
		migrate: (saved, version) => {
			const { lists } = saved as { lists: Lists };
			if (version < 3)
				for (const networks of Object.values(lists ?? {}))
					for (const charts of Object.values(networks))
						for (const chart of charts) {
							if ((chart.resolution as string) === "automatic")
								chart.resolution = "as-modelled";
							chart.filter ??= NO_FILTER;
						}
			return { lists: lists ?? {}, unsaved: false };
		},
	}),
);

const stored = () => {
	try {
		return localStorage.getItem(useChartLists.persist?.getOptions().name ?? "");
	} catch {
		return null;
	}
};

// A rehydrate hands every card new objects, which redraws every chart.
let seen = stored();

const reread = () => {
	const now = stored();
	if (now === seen || useChartLists.getState().unsaved) return;
	seen = now;
	void useChartLists.persist?.rehydrate();
};

// Another tab's save lands here before this tab writes over it.
window.addEventListener("storage", (event) => {
	if (event.key === useChartLists.persist?.getOptions().name) reread();
});

const NO_CHARTS: readonly ChartSettings[] = [];

const own = <T>(record: Record<string, T> | undefined, key: string) =>
	record && Object.hasOwn(record, key) ? record[key] : undefined;

export const defaultsFor = (framework: string) =>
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

function save(change: (lists: Lists) => Lists) {
	// Another tab's save may not have reached this one through its storage event yet.
	reread();
	try {
		// A refused write throws after the state is set, so `unsaved` goes in with the change.
		useChartLists.setState(({ lists }) => ({
			lists: change(lists),
			unsaved: true,
		}));
		useChartLists.setState({ unsaved: false });
		seen = stored();
	} catch {
		// The edit stands for this visit; a reload would lose it.
		toast.add({
			title: t`This browser did not save the change to the chart.`,
			type: "warning",
		});
	}
}

function write(
	{ project, name, framework }: Owner,
	change: (charts: readonly ChartSettings[]) => ChartSettings[],
) {
	save((lists) => {
		const networks = own(lists, project);
		return {
			...lists,
			[project]: {
				...networks,
				[name]: change(own(networks, name) ?? defaultsFor(framework)),
			},
		};
	});
}

/**
 * On an `earlier` version the change never writes the filter: it keeps the one saved,
 * and a card with rows keeps its component type, as those rows cannot change.
 */
export function updateChart(
	owner: Owner,
	id: string,
	change: Partial<ChartSettings>,
	earlier = false,
) {
	write(owner, (charts) =>
		charts.map((chart) =>
			chart.id !== id
				? chart
				: earlier
					? chart.filter.conditions.length > 0 &&
						change.componentType !== undefined &&
						change.componentType !== chart.componentType
						? chart
						: { ...chart, ...change, filter: chart.filter }
					: {
							...chart,
							...change,
							...(change.filter === undefined &&
								change.componentType !== undefined &&
								change.componentType !== chart.componentType && {
									filter: NO_FILTER,
								}),
						},
		),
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
	resolution: "as-modelled",
	type: "column",
	width: "full",
	xLimit: "largest",
	filter: NO_FILTER,
};

/** Ends the list with a blank card. */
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

/** Puts `id` where `to` is among the `shown` cards; a card the version hides keeps its slot. */
export function moveChart(
	owner: Owner,
	id: string,
	to: string,
	shown: readonly string[],
) {
	write(owner, (charts) => {
		const index = shown.indexOf(to);
		if (!shown.includes(id) || index < 0) return [...charts];
		const order = shown.filter((each) => each !== id);
		order.splice(index, 0, id);
		const byId = new Map(charts.map((chart) => [chart.id, chart]));
		const slots = order.values();
		return charts.map((chart) =>
			shown.includes(chart.id)
				? (byId.get(slots.next().value ?? "") ?? chart)
				: chart,
		);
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

/**
 * Puts a default chart's options, long x axis and filter back; its width stays. On an
 * `earlier` version a card with filter rows stays as it is, as those rows cannot change.
 */
export function resetChart(owner: Owner, id: string, earlier = false) {
	write(owner, (charts) =>
		charts.map((chart) => {
			const preset = DEFAULT_CHARTS.find(({ id }) => id === chart.preset);
			return chart.id === id &&
				preset &&
				!(earlier && chart.filter.conditions.length > 0)
				? { ...preset, id: chart.id, width: chart.width }
				: chart;
		}),
	);
}

// A list left at the new name belongs to one that held that name before.
export function moveChartList(project: string, from: string, to: string) {
	save((lists) => {
		const networks = own(lists, project);
		const list = own(networks, from);
		if (!networks) return lists;
		const { [from]: _, [to]: __, ...rest } = networks;
		return { ...lists, [project]: list ? { ...rest, [to]: list } : rest };
	});
}

export function moveProjectChartLists(from: string, to: string) {
	save((lists) => {
		const networks = own(lists, from);
		const { [from]: _, [to]: __, ...rest } = lists;
		return networks ? { ...rest, [to]: networks } : rest;
	});
}

export function forgetChartList(project: string, name: string) {
	save((lists) => {
		const networks = own(lists, project);
		if (!networks || !own(networks, name)) return lists;
		const { [name]: _, ...rest } = networks;
		return { ...lists, [project]: rest };
	});
}

export function forgetProjectChartLists(project: string) {
	save((lists) => {
		if (!own(lists, project)) return lists;
		const { [project]: _, ...rest } = lists;
		return rest;
	});
}
