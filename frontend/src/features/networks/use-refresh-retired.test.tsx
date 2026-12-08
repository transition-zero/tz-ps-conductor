import { ApiError } from "@tz-ps-conductor/sdk/client";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { expect, test, vi } from "vitest";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { renderWithQuery, waitFor } from "@/test/render";

const RETIRED = new ApiError(404, {
	type: "/problems/version-not-found",
	title: "Version not found",
	status: 404,
});

function Probe({ name }: { name: string }) {
	useRefreshRetired("gb", name, true, RETIRED);
	return null;
}

test("a network that is already retired when the card moves to it asks for its own read", async () => {
	// Arrange
	const { queryClient, rerender } = renderWithQuery(<Probe name="zonal" />);
	const invalidate = vi.spyOn(queryClient, "invalidateQueries");

	// Act
	rerender(<Probe name="nodal" />);

	// Assert
	await waitFor(() =>
		expect(invalidate).toHaveBeenCalledWith(
			{ queryKey: getGetNetworkQueryKey("gb", "nodal"), exact: true },
			{ cancelRefetch: false },
		),
	);
});

function Card({ error }: { error?: unknown }) {
	useRefreshRetired("gb", "zonal", true, error);
	return null;
}

// Every card on a dashboard uses this hook: a cache listener each scheduled a timer per
// card for every query change, and a dashboard of twenty cards held the page for seconds.
test("a read that was not retired leaves the query cache unwatched, and a retired one watches it", () => {
	// Act
	const { queryClient, rerender } = renderWithQuery(<Card />);

	// Assert
	expect(queryClient.getQueryCache().hasListeners()).toBe(false);

	// Act
	rerender(<Card error={RETIRED} />);

	// Assert
	expect(queryClient.getQueryCache().hasListeners()).toBe(true);
});
