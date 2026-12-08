import { linkOptions } from "@tanstack/react-router";
import {
	type ColumnFilters,
	readColumnFilters,
} from "@/features/components/column-filters";
import type { StatisticsSeriesSearch } from "@/features/statistics/utils";
import { pageSearch } from "@/features/visualisation/dashboards";

export function tabLinks(
	project: string,
	name: string,
	version: string | null,
) {
	const params = { project, name };
	const exact = { activeOptions: { exact: true } };
	const history = linkOptions({
		to: "/projects/$project/networks/$name/versions",
		params,
		activeOptions: { exact: true, includeSearch: false },
	});
	if (version === null) {
		return {
			overview: linkOptions({
				to: "/projects/$project/networks/$name",
				params,
				...exact,
			}),
			map: linkOptions({ to: "/projects/$project/networks/$name/map", params }),
			components: linkOptions({
				to: "/projects/$project/networks/$name/components",
				params,
			}),
			statistics: linkOptions({
				to: "/projects/$project/networks/$name/statistics",
				params,
			}),
			visualisation: linkOptions({
				to: "/projects/$project/networks/$name/visualisation",
				params,
			}),
			history,
		};
	}
	const at = { ...params, version };
	return {
		overview: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version",
			params: at,
			...exact,
		}),
		map: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/map",
			params: at,
		}),
		components: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/components",
			params: at,
		}),
		statistics: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/statistics",
			params: at,
		}),
		visualisation: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/visualisation",
			params: at,
		}),
		history,
	};
}

export function componentTypeLink(
	project: string,
	name: string,
	version: string | null,
	type: string,
	only?: string,
) {
	const search = only === undefined ? {} : { only };
	return version === null
		? linkOptions({
				to: "/projects/$project/networks/$name/components/$type",
				params: { project, name, type },
				search,
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/components/$type",
				params: { project, name, version, type },
				search,
			});
}

export function statisticsLink(
	project: string,
	name: string,
	version: string | null,
	group?: string,
	series?: StatisticsSeriesSearch,
) {
	return version === null
		? linkOptions({
				to: "/projects/$project/networks/$name/statistics",
				params: { project, name },
				search: { group, series },
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/statistics",
				params: { project, name, version },
				search: { group, series },
			});
}

// The page filter stays in the address as the dashboard, the card and the version change.
const keptPage = (search: Record<string, unknown>) => pageSearch(search);

/** One dashboard of the Visualisation tab, at `version` or the current one. */
export function dashboardLink(
	project: string,
	name: string,
	version: string | null,
	dashboard: string,
) {
	return version === null
		? linkOptions({
				to: "/projects/$project/networks/$name/visualisation/$dashboard",
				params: { project, name, dashboard },
				search: keptPage,
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/visualisation/$dashboard",
				params: { project, name, version, dashboard },
				search: keptPage,
			});
}

/**
 * What a card's editor opens on: its Filters tab, its settings hidden for full view, and
 * for the card `new` the kind of card being added.
 */
export interface CardSearch {
	tab?: "filters";
	panel?: "hidden";
	kind?: "chart" | "table" | "metric" | "markdown";
}

/** A dashboard card in its editor, at `version` or the current one. */
export function cardLink(
	project: string,
	name: string,
	version: string | null,
	dashboard: string,
	card: string,
	search: CardSearch = {},
) {
	const kept = (held: Record<string, unknown>) => ({
		...keptPage(held),
		...search,
	});
	return version === null
		? linkOptions({
				to: "/projects/$project/networks/$name/visualisation/$dashboard/cards/$card",
				params: { project, name, dashboard, card },
				search: kept,
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/visualisation/$dashboard/cards/$card",
				params: { project, name, version, dashboard, card },
				search: kept,
			});
}

/** The full series page for one attribute of a type, at `version` or the current one. */
export function seriesPageLink(
	project: string,
	name: string,
	version: string | null,
	type: string,
	search: { attribute: string; name?: string; component?: string },
) {
	return version === null
		? linkOptions({
				to: "/projects/$project/networks/$name/components/$type/series",
				params: { project, name, type },
				search,
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/components/$type/series",
				params: { project, name, version, type },
				search,
			});
}

// `only` as the router parsed it, so the router has no cause to rewrite the URL; the
// page reads the names from the URL itself. Under a base path the router rewrites it
// as it mounts anyway, so there a hand-typed number reads as JSON writes it back:
// `1e3` as `1000`, `1.50` as `1.5`.
// `add`, any value, opens the Add panel on the current version.
// A malformed `filter` is undefined rather than left out, as the router would then pass
// on the raw one.
export function readComponentTypeSearch(search: Record<string, unknown>): {
	only?: unknown;
	add?: unknown;
	filter?: ColumnFilters | undefined;
} {
	return {
		...(search.only !== undefined && { only: search.only }),
		...(search.add !== undefined && { add: search.add }),
		...(search.filter !== undefined && {
			filter: readColumnFilters(search.filter),
		}),
	};
}
