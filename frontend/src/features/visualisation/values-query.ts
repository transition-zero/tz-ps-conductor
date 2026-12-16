import { queryOptions } from "@tanstack/react-query";
import type {
	FilterCondition,
	Network,
	ValueFilter,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	queryNetworkValues,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { RUNNING_CHARTS } from "@/features/visualisation/constants";

const waiting: (() => void)[] = [];
let running = 0;

// A finished read hands its slot straight to the next in line, so none can jump the queue.
async function inTurn<T>(
	signal: AbortSignal,
	read: () => Promise<T>,
): Promise<T> {
	if (running < RUNNING_CHARTS) running += 1;
	else
		await new Promise<void>((resolve, reject) => {
			const go = () => {
				signal.removeEventListener("abort", drop);
				resolve();
			};
			const drop = () => {
				waiting.splice(waiting.indexOf(go), 1);
				reject(signal.reason);
			};
			waiting.push(go);
			signal.addEventListener("abort", drop, { once: true });
		});
	try {
		return await read();
	} finally {
		const next = waiting.shift();
		if (next) next();
		else running -= 1;
	}
}

/**
 * `values:query` as a query, which Orval generates as a mutation. At most
 * `RUNNING_CHARTS` run at once, in the order they start.
 */
export function valuesQueryOptions(
	project: string,
	name: string,
	network: Pick<Network, "version_id" | "results_run_id">,
	body: ValueQuery,
) {
	return queryOptionsOf(project, name, network, body, true);
}

/**
 * How many components `filter` keeps, grouped by `groupBy`, under the page's conditions;
 * outside the charts' queue.
 */
export function countQueryOptions(
	project: string,
	name: string,
	network: Pick<Network, "version_id" | "results_run_id">,
	filter: ValueFilter,
	groupBy: string[] = [],
	page: readonly FilterCondition[] = [],
) {
	return queryOptionsOf(
		project,
		name,
		network,
		{
			aggregate: "count",
			group_by: groupBy,
			filter,
			...pageConditions(page),
		},
		false,
	);
}

/** A request's `page_conditions`, left out where the page sets none. */
export const pageConditions = (page: readonly FilterCondition[]) =>
	page.length > 0 ? { page_conditions: [...page] } : {};

function queryOptionsOf(
	project: string,
	name: string,
	network: Pick<Network, "version_id" | "results_run_id">,
	body: ValueQuery,
	queued: boolean,
) {
	const version = network.version_id ?? undefined;
	const read = (signal: AbortSignal) =>
		queryNetworkValues(
			project,
			name,
			body,
			version === undefined ? undefined : { version },
			{ signal },
		);
	return queryOptions({
		// The key pins the version, its run and the body, so an answer never changes.
		staleTime: "static",
		queryKey: [
			// Under the network's own key, so `removePath` on the network reaches it.
			`${getGetNetworkQueryKey(project, name)[0]}/values:query`,
			version ?? null,
			network.results_run_id ?? null,
			body,
		] as const,
		queryFn: ({ signal }) =>
			queued ? inTurn(signal, () => read(signal)) : read(signal),
	});
}
