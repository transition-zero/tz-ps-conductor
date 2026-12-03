import { t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListNetworkDashboardsQueryOptions } from "@tz-ps-conductor/sdk/generated/dashboards/dashboards";
import type {
	Card,
	Dashboard,
	FilterCondition,
} from "@tz-ps-conductor/sdk/generated/model";
import type { ChartWindow } from "@/components/chart";
import type { CardSearch } from "@/features/shell/tab-links";
import { isApiNotFound } from "@/lib/errors";
import { toast } from "@/ui/toast";

/**
 * The read of a network's dashboards. A card keeps its object across a save, since its
 * chart's settings and its filter rows' ids are held against it, so the answer is never
 * merged into the last one.
 */
export const dashboardsQueryOptions = (project: string, name: string) => ({
	...getListNetworkDashboardsQueryOptions(project, name),
	structuralSharing: false,
});

/**
 * A network's dashboards for a route's `beforeLoad`: none where the read failed, which
 * the tab then reports with a way to try again.
 */
export async function loadDashboards(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<Dashboard[]> {
	try {
		const page = await queryClient.query({
			...dashboardsQueryOptions(project, name),
			staleTime: "static",
		});
		return page.items;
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
		const over = named(name).length - NAME_LENGTH;
		const copy = named(over > 0 ? name.slice(0, -over).trimEnd() : name);
		if (!held.has(copy.toLowerCase())) return copy;
	}
}

const KINDS: readonly unknown[] = ["chart", "table", "metric", "text"];

export const cardSearch = (search: Record<string, unknown>): CardSearch => ({
	...(search.tab === "filters" && { tab: "filters" }),
	...(search.panel === "hidden" && { panel: "hidden" }),
	...(KINDS.includes(search.kind) && { kind: search.kind as Card["kind"] }),
});

/** The card open in its editor, and what the editor opens on; `new` for one not yet added. */
export interface CardEditing extends CardSearch {
	card: string;
}

/** The keys the page filter offers: those most component types hold, and one step through a bus. */
export const PAGE_KEYS: readonly string[] = ["carrier", "bus", "bus.carrier"];

/** The page filter as the dashboard's address holds it. */
export interface PageSearch {
	filter?: FilterCondition[];
	window?: ChartWindow;
}

const isWindow = (window: unknown): window is ChartWindow =>
	typeof window === "object" &&
	window !== null &&
	Number.isInteger((window as ChartWindow).offset) &&
	Number.isInteger((window as ChartWindow).length) &&
	(window as ChartWindow).offset >= 0 &&
	(window as ChartWindow).length > 0;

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
