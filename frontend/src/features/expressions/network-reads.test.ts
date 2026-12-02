import { QueryClient } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { expect, test } from "vitest";
import { networkPreview } from "@/features/expressions/preview";
import { constraintCheckQueryOptions } from "@/features/expressions/use-constraint-check";
import { removePath } from "@/lib/query-client";

test("a network's expression previews and constraint checks go with its path", () => {
	// Arrange
	const queryClient = new QueryClient();
	const network = { project: "gb", name: "base case", version_id: "1" };
	queryClient.setQueryData(networkPreview(network, "constraint").queryKey, 1);
	queryClient.setQueryData(
		constraintCheckQueryOptions(network, [], undefined).queryKey,
		{ constraints: [] },
	);

	// Act
	removePath(queryClient, getGetNetworkQueryKey("gb", "base case")[0]);

	// Assert
	expect(queryClient.getQueryCache().getAll()).toEqual([]);
});
