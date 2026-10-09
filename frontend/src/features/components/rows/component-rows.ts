import {
	getListComponentsSuspenseQueryOptions,
	listComponents,
} from "#/sdk/generated/components/components";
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
	version: string | undefined,
	signal: AbortSignal,
): Promise<ComponentPage> {
	const first = await listComponents(
		project,
		network,
		type,
		{ limit: PAGE_SIZE, offset: 0, ...(version && { version }) },
		{ signal },
	);
	const offsets: number[] = [];
	for (let offset = PAGE_SIZE; offset < first.total; offset += PAGE_SIZE) {
		offsets.push(offset);
	}
	// Later pages are read at the first page's version, so a save between two
	// requests cannot shift a component across a page boundary.
	const later: ComponentPage[] = [];
	let next = 0;
	async function worker() {
		while (next < offsets.length) {
			const index = next++;
			later[index] = await listComponents(
				project,
				network,
				type,
				{ limit: PAGE_SIZE, offset: offsets[index], version: first.version_id },
				{ signal },
			).catch((error) => {
				next = offsets.length;
				throw error;
			});
		}
	}
	await Promise.all(Array.from({ length: PAGES_IN_FLIGHT }, worker));
	const items = [first, ...later].flatMap((page) => page.items);
	return { ...first, items, limit: items.length };
}

// The whole type, cached under the list's key with no paging, so invalidating the
// type's list refreshes it. Without a version it is the latest.
export function componentRowsQueryOptions(
	project: string,
	network: string,
	type: string,
	version?: string,
) {
	return getListComponentsSuspenseQueryOptions(
		project,
		network,
		type,
		version === undefined ? undefined : { version },
		{
			query: {
				queryFn: ({ signal }) =>
					readWholeType(project, network, type, version, signal),
			},
		},
	);
}
