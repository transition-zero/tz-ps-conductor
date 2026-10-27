import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { fetchFresh } from "./fetch-fresh";

const KEY = ["/projects/p/networks/n"];

function pageReading(queryClient: QueryClient) {
	queryClient.setQueryData(KEY, "cached");
	const page = new QueryObserver(queryClient, {
		queryKey: KEY,
		queryFn: ({ signal }) =>
			new Promise<string>((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
			}),
	});
	const unsubscribe = page.subscribe(() => undefined);
	void page.refetch();
	return unsubscribe;
}

function client() {
	return new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
	});
}

test("a page's read of the same key in flight, cancelled when the page goes, neither delays nor reverts the fresh read", async () => {
	// Arrange
	const queryClient = client();
	const unsubscribe = pageReading(queryClient);

	// Act
	const fresh = fetchFresh(queryClient, KEY, async () => "current");
	unsubscribe();

	// Assert
	await expect(fresh).resolves.toBe("current");
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(queryClient.getQueryData(KEY)).toBe("current");
});
