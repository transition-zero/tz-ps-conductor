import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { Network, ValueQuery } from "@tz-ps-conductor/sdk/generated/model";
import { getQueryNetworkValuesResponseMock } from "@tz-ps-conductor/sdk/generated/networks/networks.faker";
import { getQueryNetworkValuesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { RUNNING_CHARTS } from "@/features/visualisation/constants";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { server } from "@/test/server";

const network: Pick<Network, "version_id" | "results_run_id"> = {
	version_id: "v3",
	results_run_id: null,
};
const refused: ValueQuery = { expression: "Generator.p_nom +" };
const problem = {
	type: "/problems/invalid-derived-values",
	title: "Invalid derived values",
	status: 422,
	detail: "the formula ends after +",
};

let sent: string[];
let releases: (() => void)[];
let running: number;
let mostRunning: number;

beforeEach(() => {
	sent = [];
	releases = [];
	running = 0;
	mostRunning = 0;
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			sent.push(body.expression ?? "");
			running += 1;
			mostRunning = Math.max(mostRunning, running);
			await new Promise<void>((resolve) => releases.push(resolve));
			running -= 1;
			if (body.expression === refused.expression)
				throw HttpResponse.json(problem, { status: 422 });
			return getQueryNetworkValuesResponseMock({ expression: body.expression });
		}),
	);
});

const read = (client: QueryClient, expression: string) =>
	client.fetchQuery(valuesQueryOptions("gb", "zonal", network, { expression }));

test("at most RUNNING_CHARTS card reads run at once, and the next starts when one ends", async () => {
	// Arrange
	const client = new QueryClient();
	const expressions = Array.from(
		{ length: RUNNING_CHARTS + 1 },
		(_, index) => `Generator.p_nom * ${index}`,
	);

	// Act
	const reads = Promise.all(expressions.map((body) => read(client, body)));

	// Assert
	await expect.poll(() => releases).toHaveLength(RUNNING_CHARTS);
	releases.shift()?.();
	await expect.poll(() => sent).toEqual(expressions);
	await expect.poll(() => releases).toHaveLength(RUNNING_CHARTS);
	for (const release of releases) release();
	await reads;
	expect(mostRunning).toBe(RUNNING_CHARTS);
});

test("a refused read rejects with its own problem, and leaves the other reads answered", async () => {
	// Arrange
	const client = new QueryClient();

	// Act
	const reads = Promise.allSettled([
		read(client, refused.expression ?? ""),
		read(client, "Generator.marginal_cost"),
	]);
	await expect.poll(() => releases).toHaveLength(2);
	for (const release of releases) release();

	// Assert
	const [rejected, answered] = await reads;
	expect(rejected).toEqual({
		status: "rejected",
		reason: new ApiError(422, problem),
	});
	expect(answered).toMatchObject({
		status: "fulfilled",
		value: { expression: "Generator.marginal_cost" },
	});
});
