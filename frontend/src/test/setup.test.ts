import { expect, test } from "vitest";

test("a request with no handler fails rather than reaching the network", async () => {
	const error = await fetch("/api/no-handler").catch((caught: Error) => caught);

	expect((error as Error).cause).toMatchObject({
		message: expect.stringContaining('"error" strategy'),
	});
});
