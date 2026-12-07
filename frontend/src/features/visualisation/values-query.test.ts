import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type {
	GroupedValues,
	Network,
	ValueQuery,
	ValueQueryBatch,
} from "@tz-ps-conductor/sdk/generated/model";
import { getQueryNetworkValuesResponseMock } from "@tz-ps-conductor/sdk/generated/networks/networks.faker";
import { getQueryNetworkValuesBatchMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { beforeEach, expect, test } from "vitest";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { server } from "@/test/server";

const network: Pick<Network, "version_id" | "results_run_id"> = {
	version_id: "v3",
	results_run_id: null,
};
const capacity: ValueQuery = { expression: "Generator.p_nom" };
const cost: ValueQuery = { expression: "Generator.marginal_cost" };
const refused: ValueQuery = { expression: "Generator.p_nom +" };
const problem = {
	type: "/problems/invalid-derived-values",
	title: "Invalid derived values",
	status: 422,
	detail: "the formula ends after +",
};

let batches: ValueQueryBatch[];
let answers: Map<string, GroupedValues>;
let release: () => void;

beforeEach(() => {
	batches = [];
	answers = new Map();
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getQueryNetworkValuesBatchMockHandler(async ({ request }) => {
			const batch = (await request.clone().json()) as ValueQueryBatch;
			batches.push(batch);
			await held;
			return {
				version_id: "v3",
				results: batch.queries.map((body) =>
					body.expression === refused.expression
						? { grouped_values: null, problem }
						: { grouped_values: answerFor(body), problem: null },
				),
			};
		}),
	);
});

function answerFor(body: ValueQuery) {
	const answer = getQueryNetworkValuesResponseMock({
		expression: body.expression ?? "",
	});
	answers.set(body.expression ?? "", answer);
	return answer;
}

const read = (client: QueryClient, body: ValueQuery) =>
	client.fetchQuery(valuesQueryOptions("gb", "zonal", network, body));

test("reads started together go in one request, and each resolves to its own answer", async () => {
	// Arrange
	const client = new QueryClient();

	// Act
	const reads = Promise.all([read(client, capacity), read(client, cost)]);
	release();

	// Assert
	const [first, second] = await reads;
	expect(batches).toEqual([{ queries: [capacity, cost] }]);
	expect(first).toEqual(answers.get("Generator.p_nom"));
	expect(second).toEqual(answers.get("Generator.marginal_cost"));
});

test("a refused query rejects with its own problem, and leaves the others answered", async () => {
	// Arrange
	const client = new QueryClient();

	// Act
	const reads = Promise.allSettled([read(client, refused), read(client, cost)]);
	release();

	// Assert
	const [rejected, answered] = await reads;
	expect(rejected).toEqual({
		status: "rejected",
		reason: new ApiError(422, problem),
	});
	expect(rejected.status === "rejected" && rejected.reason.body).toEqual(
		problem,
	);
	expect(answered.status).toBe("fulfilled");
});

test("a read cancelled while its batch runs leaves the others answered", async () => {
	// Arrange
	const client = new QueryClient();
	const options = valuesQueryOptions("gb", "zonal", network, capacity);
	const left = client.fetchQuery(options).catch((reason: unknown) => reason);
	const kept = read(client, cost);
	await expect.poll(() => batches).toHaveLength(1);

	// Act
	await client.cancelQueries({ queryKey: options.queryKey });
	release();

	// Assert
	expect(await kept).toEqual(answers.get("Generator.marginal_cost"));
	expect(await left).toBeInstanceOf(Error);
});
