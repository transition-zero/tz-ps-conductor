import { useSuspenseQuery } from "@tanstack/react-query";
import {
	getListComponentsSuspenseQueryOptions,
	listComponents,
} from "#/sdk/generated/components/components";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentPage } from "#/sdk/generated/model/componentPage";

// The API's maximum page size; step by this, not the echoed `limit`.
const PAGE_SIZE = 200;
// Each request rebuilds the type's list on the server, so a large type must not
// send all its pages at once.
const PAGES_IN_FLIGHT = 8;

async function readWholeType(
	project: string,
	network: string,
	type: string,
	signal: AbortSignal,
): Promise<ComponentPage> {
	const first = await listComponents(
		project,
		network,
		type,
		{ limit: PAGE_SIZE, offset: 0 },
		{ signal },
	);
	const offsets: number[] = [];
	for (let offset = PAGE_SIZE; offset < first.total; offset += PAGE_SIZE) {
		offsets.push(offset);
	}
	// Later pages are read at the first page's version, so a save between two
	// requests cannot shift a component across a page boundary.
	const later: ComponentPage[] = [];
	for (let start = 0; start < offsets.length; start += PAGES_IN_FLIGHT) {
		const batch = await Promise.all(
			offsets
				.slice(start, start + PAGES_IN_FLIGHT)
				.map((offset) =>
					listComponents(
						project,
						network,
						type,
						{ limit: PAGE_SIZE, offset, version: first.version_id },
						{ signal },
					),
				),
		);
		later.push(...batch);
	}
	const items = [first, ...later].flatMap((page) => page.items);
	return { ...first, items, limit: items.length };
}

// The whole type, cached under the list's unparameterised key, so invalidating the
// type's list refreshes it.
export function componentRowsQueryOptions(
	project: string,
	network: string,
	type: string,
) {
	return getListComponentsSuspenseQueryOptions(
		project,
		network,
		type,
		undefined,
		{
			query: {
				queryFn: ({ signal }) => readWholeType(project, network, type, signal),
			},
		},
	);
}

// The page reads its rows only through this hook, so where they come from can change
// without the page knowing.
export function useComponentRows(
	project: string,
	network: string,
	type: string,
): ComponentBody[] {
	const { data } = useSuspenseQuery(
		componentRowsQueryOptions(project, network, type),
	);
	return data.items;
}
