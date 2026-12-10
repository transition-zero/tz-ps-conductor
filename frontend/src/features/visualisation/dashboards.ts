import { t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { FilterCondition } from "@tz-ps-conductor/sdk/generated/model";
import {
	getListNetworkViewsQueryKey,
	listNetworkViews,
} from "@tz-ps-conductor/sdk/generated/views/views";
import type { ChartWindow } from "@/components/chart";
import { MIN_ZOOM } from "@/components/chart/time";
import type { CardSearch } from "@/features/shell/tab-links";
import type { CardContent, Dashboard } from "@/features/visualisation/model";
import { readView, STARTING_IDS } from "@/features/visualisation/views";
import { isApiNotFound } from "@/lib/errors";
import { toast } from "@/ui/toast";

export interface DashboardList {
	items: Dashboard[];
}

/**
 * The read of a network's views as dashboards. A card keeps its object across a save,
 * since its chart's settings and its filter rows' ids are held against it, so the
 * answer is never merged into the last one.
 */
export const dashboardsQueryOptions = (project: string, name: string) => ({
	queryKey: getListNetworkViewsQueryKey(project, name),
	queryFn: async ({
		signal,
	}: {
		signal: AbortSignal;
	}): Promise<DashboardList> => ({
		items: (await listNetworkViews(project, name, { signal })).items.map(
			readView,
		),
	}),
	structuralSharing: false,
});

/**
 * The ids of a network's dashboards for a route's `beforeLoad`, each with the starting
 * view it was saved from: the starting views' where nothing is saved, and none where
 * the read failed, which the tab then reports with a way to try again.
 */
export async function loadDashboards(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<Pick<Dashboard, "id" | "layout">[]> {
	try {
		const page = await queryClient.query({
			...dashboardsQueryOptions(project, name),
			staleTime: "static",
		});
		return page.items.length > 0
			? page.items
			: STARTING_IDS.map((id) => ({ id, layout: id }));
	} catch (error) {
		if (isApiNotFound(error)) throw notFound();
		return [];
	}
}

export function sayGone() {
	toast.add({ title: t`That dashboard no longer exists` });
}

/**
 * The name a new dashboard takes: `Dashboard 2`, or the lowest number above it that no
 * dashboard holds, ignoring case.
 */
export function newDashboardName(taken: readonly string[]): string {
	const held = new Set(taken.map((name) => name.trim().toLowerCase()));
	for (let number = 2; ; number++) {
		const name = t`Dashboard ${number}`;
		if (!held.has(name.toLowerCase())) return name;
	}
}

const NAME_LENGTH = 60;

/**
 * The name a copy takes: `<name> copy`, numbered from 2 where that is taken, and cut
 * to the 60 characters a dashboard's name may hold.
 */
export function copyName(name: string, taken: readonly string[]): string {
	const held = new Set(taken.map((each) => each.trim().toLowerCase()));
	for (let number = 1; ; number++) {
		const named = (base: string) =>
			number === 1 ? t`${base} copy` : t`${base} copy ${number}`;
		// The server counts characters, not UTF-16 units.
		const characters = [...name];
		const over = [...named(name)].length - NAME_LENGTH;
		const copy = named(
			over > 0 ? characters.slice(0, -over).join("").trimEnd() : name,
		);
		if (!held.has(copy.toLowerCase())) return copy;
	}
}

const KINDS: readonly unknown[] = [
	"chart",
	"table",
	"metric",
	"markdown",
	"map",
];

export const cardSearch = (search: Record<string, unknown>): CardSearch => ({
	...(search.tab === "filters" && { tab: "filters" }),
	...(search.panel === "hidden" && { panel: "hidden" }),
	...(KINDS.includes(search.kind) && {
		kind: search.kind as Exclude<CardContent["kind"], "merit">,
	}),
});

/** The card open in its editor, and what the editor opens on; `new` for one not yet added. */
export interface CardEditing extends CardSearch {
	card: string;
}

/** The keys the page filter offers: those most component types hold, and one step through a bus. */
export const PAGE_KEYS: readonly string[] = ["carrier", "bus", "bus.carrier"];

/** The labels of a page window's first and last snapshot, so a link keeps its dates. */
export interface PageWindow {
	from: string;
	to: string;
}

/** The page filter as the dashboard's address holds it. */
export interface PageSearch {
	filter?: FilterCondition[];
	window?: PageWindow;
}

const isWindow = (window: unknown): window is PageWindow => {
	const { from, to } = (window ?? {}) as PageWindow;
	return typeof from === "string" && typeof to === "string";
};

/** Null where `labels` hold neither end, or the window is shorter than a zoom. */
export function windowAt(
	labels: readonly string[],
	window: PageWindow | undefined,
): ChartWindow | null {
	if (window === undefined) return null;
	const offset = labels.indexOf(window.from);
	const length = labels.indexOf(window.to) - offset + 1;
	return offset >= 0 && length >= MIN_ZOOM ? { offset, length } : null;
}

export const windowLabels = (
	labels: readonly string[],
	{ offset, length }: ChartWindow,
): PageWindow => ({
	from: labels[offset] ?? "",
	to: labels[offset + length - 1] ?? "",
});

const isCondition = (condition: unknown): condition is FilterCondition => {
	const { key, operator, values } = (condition ?? {}) as FilterCondition;
	return (
		PAGE_KEYS.includes(key) &&
		(operator === "in" || operator === "not in") &&
		Array.isArray(values) &&
		values.length > 0 &&
		values.every((value) => value === null || typeof value === "string")
	);
};

/** The page filter from a dashboard's search: conditions on the page's keys, and a window. */
export function pageSearch(search: Record<string, unknown>): PageSearch {
	const filter = Array.isArray(search.filter)
		? search.filter.filter(isCondition)
		: [];
	return {
		...(filter.length > 0 && { filter }),
		...(isWindow(search.window) && { window: search.window }),
	};
}

/** `href`, an address under the starting view `from`, under the view saved from it. */
export const savedLink = (href: string, from: string, to: string) =>
	href.replace(
		`/visualisation/${encodeURIComponent(from)}`,
		`/visualisation/${encodeURIComponent(to)}`,
	);
