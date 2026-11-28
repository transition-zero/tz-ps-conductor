import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { entryColours } from "@/components/chart";
import {
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
	hasTypePage,
	loadComponentTypes,
	outputSeriesOf,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { SINGLE_SERIES_COLOUR } from "@/features/series/constants";
import { seriesField } from "@/features/series/series-set";
import { isApiNotFound } from "@/lib/errors";

interface SeriesPageAddress {
	project: string;
	name: string;
	// Left out for the current version.
	version?: string;
	type: string;
	attribute: string | undefined;
	// A navigation within the page, such as a page step, rather than arriving on it.
	inPage?: boolean;
}

/**
 * What the full page cannot draw without: the network, its types and the type's
 * fields. A type with no page is not found, and so is an attribute that `seriesField`
 * does not take, or an output the rows' solve holds no series of. Within the page, a
 * solve that no longer holds the output answers "vanished", for the route to let go of
 * it rather than lose the page.
 */
export async function loadSeriesPage(
	queryClient: QueryClient,
	{
		project,
		name,
		version,
		type,
		attribute,
		inPage = false,
	}: SeriesPageAddress,
): Promise<"vanished" | undefined> {
	const { network, types } = await loadComponentTypes(
		queryClient,
		project,
		name,
		version,
	);
	if (
		type === CUSTOM_CONSTRAINTS ||
		!(await hasTypePage(queryClient, network.framework, types, type))
	)
		throw notFound();
	try {
		const description = await queryClient.query({
			...componentTypeQueryOptions(network.framework, type),
			staleTime: "static",
		});
		if (attribute === undefined) return undefined;
		const field = seriesField(description, attribute);
		if (field === undefined) throw notFound();
		if (!field.is_output) return undefined;
		// Not "static": a save or a solve since can change the current version's results.
		const { outputs } = await queryClient.fetchQuery(
			componentRowsQueryOptions(project, name, type, version),
		);
		if (
			outputs?.status !== "succeeded" ||
			!Object.hasOwn(outputSeriesOf(outputs), attribute)
		) {
			if (inPage) return "vanished";
			throw notFound();
		}
		return undefined;
	} catch (error) {
		if (isApiNotFound(error)) throw notFound();
		throw error;
	}
}

/** The rows, then the series index at the version they answer with; not awaited. */
export function prefetchSeriesPage(
	queryClient: QueryClient,
	{ project, name, version, type }: Omit<SeriesPageAddress, "attribute">,
): void {
	void queryClient
		.fetchQuery(componentRowsQueryOptions(project, name, type, version))
		.then((page) =>
			queryClient.prefetchQuery(
				componentSeriesQueryOptions(project, name, page.version_id),
			),
		)
		.catch(() => {});
}

/** Each series' colour on the chart, in order; one series takes the first palette colour. */
export const seriesColours = (count: number): readonly string[] =>
	count === 1 ? [SINGLE_SERIES_COLOUR] : entryColours(count);

/** The `table` of a series export: the type's URL token and the attribute without its `[…]` suffix, lower-cased. */
export const seriesTable = (type: string, attribute: string): string =>
	`${type}.${attribute.split("[", 1)[0]}`.toLowerCase();
