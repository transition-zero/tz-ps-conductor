import { msg } from "@lingui/core/macro";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChartSettings } from "@/features/visualisation/utils";

// shortcut: the least list state Add, Duplicate, Remove, Move and Width need; #2581's
// card list store replaces this file and keeps the hook's shape.
export const useChartLists = create<{
	lists: Record<string, ChartSettings[]>;
}>()(
	persist(() => ({ lists: {} }), { name: "conductor:chart-lists", version: 0 }),
);

const BLANK: Omit<ChartSettings, "id"> = {
	title: msg`New chart`,
	result: false,
	componentType: "",
	value: { name: "", expression: "", unit: null },
	x: "component",
	colour: null,
	facet: null,
	aggregate: "sum",
	resolution: "automatic",
	type: "column",
	width: "full",
};

export function isBlankChart(settings: ChartSettings) {
	return settings.value.expression === "";
}

export function useChartList(
	project: string,
	name: string,
	defaults: readonly ChartSettings[],
) {
	const key = `${project}/${name}`;
	const charts = useChartLists((state) => state.lists[key]) ?? defaults;
	const change = (
		next: (charts: readonly ChartSettings[]) => ChartSettings[],
	) =>
		useChartLists.setState(({ lists }) => ({
			lists: { ...lists, [key]: next(lists[key] ?? defaults) },
		}));
	return {
		charts,
		add: () => {
			const id = crypto.randomUUID();
			change((list) => [...list, { ...BLANK, id }]);
			return id;
		},
		duplicate: (id: string) =>
			change((list) =>
				list.flatMap((each) =>
					each.id === id
						? [each, { ...each, id: crypto.randomUUID() }]
						: [each],
				),
			),
		remove: (id: string) =>
			change((list) => list.filter((each) => each.id !== id)),
		setWidth: (id: string, width: ChartSettings["width"]) =>
			change((list) =>
				list.map((each) => (each.id === id ? { ...each, width } : each)),
			),
		// Puts `id` where `to` is, so a card hidden between them keeps its place.
		move: (id: string, to: string) =>
			change((list) => {
				const from = list.findIndex((each) => each.id === id);
				const index = list.findIndex((each) => each.id === to);
				if (from < 0 || index < 0) return [...list];
				const next = list.filter((each) => each.id !== id);
				next.splice(index, 0, list[from] as ChartSettings);
				return next;
			}),
		restore: () =>
			useChartLists.setState(({ lists }) => {
				const { [key]: _, ...rest } = lists;
				return { lists: rest };
			}),
	};
}
