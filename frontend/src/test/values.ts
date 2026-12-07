import type {
	GroupedValues,
	GroupedValuesResult,
	Error as Problem,
	ValueQuery,
	ValueQueryBatch,
} from "@tz-ps-conductor/sdk/generated/model";
import { getQueryNetworkValuesResponseMock } from "@tz-ps-conductor/sdk/generated/networks/networks.faker";
import { getQueryNetworkValuesBatchMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";

/**
 * One query's answer as `values:query` gives it alone. A thrown response is its problem:
 * a 4xx answers in the query's result, and a 5xx fails the whole batch, as on the server.
 */
export type AnswerQuery = (
	body: ValueQuery,
	request: Request,
) => GroupedValues | Promise<GroupedValues>;

/**
 * `values:batch` answering each query with `answer`, in order.
 *
 * @example
 * server.use(answerEachQuery((body) => answerFor(body)));
 */
export function answerEachQuery(
	answer: AnswerQuery = () => getQueryNetworkValuesResponseMock(),
) {
	return getQueryNetworkValuesBatchMockHandler(async ({ request }) => {
		const { queries } = (await request.clone().json()) as ValueQueryBatch;
		const results: GroupedValuesResult[] = [];
		for (const body of queries)
			results.push(await answerOne(answer, body, request));
		const version = new URL(request.url).searchParams.get("version");
		return { version_id: version ?? "v1", results };
	});
}

async function answerOne(
	answer: AnswerQuery,
	body: ValueQuery,
	request: Request,
): Promise<GroupedValuesResult> {
	try {
		return { grouped_values: await answer(body, request), problem: null };
	} catch (thrown) {
		if (!(thrown instanceof Response) || thrown.status >= 500) throw thrown;
		return { grouped_values: null, problem: (await thrown.json()) as Problem };
	}
}
