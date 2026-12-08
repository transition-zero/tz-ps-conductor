import { QueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model";
import { getListNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { expect, test } from "vitest";
import { renameInLists } from "@/features/networks/utils";

type Page = { items: NetworkSummary[]; total: number };

const listing = (name: string) =>
	({ items: [{ project: "gb", name }], total: 1 }) as Page;

test("a rename holds the new name over a list read that resolved before it", async () => {
	// Arrange
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const queryKey = getListNetworksQueryKey("gb");
	queryClient.setQueryData<Page>(queryKey, listing("zonal"));
	let answer: (page: Page) => void = () => {};
	void queryClient
		.fetchQuery<Page>({
			queryKey,
			staleTime: 0,
			queryFn: () =>
				new Promise<Page>((resolve) => {
					answer = resolve;
				}),
		})
		.catch(() => {});
	await Promise.resolve();
	// The read answers the old name one step before the rename writes, so the cancel is
	// too late for it and its own write lands after the rename's.
	answer(listing("zonal"));
	await Promise.resolve();

	// Act
	await renameInLists(queryClient, {
		project: "gb",
		from: "zonal",
		to: "zonal-2030",
	});

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(queryClient.getQueryData<Page>(queryKey)?.items[0]?.name).toBe(
		"zonal-2030",
	);
});
