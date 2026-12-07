import { queryOptions } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type {
	FilterCondition,
	GroupedValues,
	GroupedValuesResult,
	Network,
	ValueFilter,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	queryNetworkValues,
	queryNetworkValuesBatch,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	QUERIES_PER_BATCH,
	RUNNING_CHARTS,
} from "@/features/visualisation/constants";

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

interface BatchedRead {
	body: ValueQuery;
	signal: AbortSignal;
	resolve: (answer: GroupedValues) => void;
	reject: (reason: unknown) => void;
}

interface Batch {
	project: string;
	name: string;
	version: string | undefined;
	reads: BatchedRead[];
}

const gathering = new Map<string, Batch>();

/**
 * One card's answer, read in a `values:batch` request with every other card read that
 * starts before the next microtask on the same version. A query the batch refuses alone rejects
 * as its own `values:query` would.
 */
function readInBatch(
	project: string,
	name: string,
	version: string | undefined,
	body: ValueQuery,
	signal: AbortSignal,
) {
	return new Promise<GroupedValues>((resolve, reject) => {
		const read = { body, signal, resolve, reject };
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
		const key = JSON.stringify([project, name, version ?? null]);
		const batch = gathering.get(key);
		if (batch) batch.reads.push(read);
		else {
			gathering.set(key, { project, name, version, reads: [read] });
			queueMicrotask(() => sendGathered(key));
		}
	});
}

function sendGathered(key: string) {
	const batch = gathering.get(key);
	gathering.delete(key);
	if (!batch) return;
	const reads = batch.reads.filter((read) => !read.signal.aborted);
	for (let start = 0; start < reads.length; start += QUERIES_PER_BATCH)
		void sendBatch(batch, reads.slice(start, start + QUERIES_PER_BATCH));
}

async function sendBatch(batch: Batch, reads: BatchedRead[]) {
	const controller = abortWhenEveryReadIs(reads);
	const params =
		batch.version === undefined ? undefined : { version: batch.version };
	try {
		const answer = await inTurn(controller.signal, () =>
			queryNetworkValuesBatch(
				batch.project,
				batch.name,
				{ queries: reads.map((read) => read.body) },
				params,
				{ signal: controller.signal },
			),
		);
		for (const [index, read] of reads.entries())
			settle(read, answer.results[index]);
	} catch (error) {
		for (const read of reads) read.reject(error);
	}
}

// The request outlives a card that leaves, for the cards still waiting on it.
function abortWhenEveryReadIs(reads: BatchedRead[]) {
	const controller = new AbortController();
	let open = reads.length;
	for (const read of reads)
		read.signal.addEventListener(
			"abort",
			() => {
				open -= 1;
				if (open === 0) controller.abort();
			},
			{ once: true },
		);
	return controller;
}

function settle(read: BatchedRead, result: GroupedValuesResult | undefined) {
	if (result?.problem)
		read.reject(new ApiError(result.problem.status, result.problem));
	else if (result?.grouped_values) read.resolve(result.grouped_values);
	else read.reject(new Error("values:batch answered no result for the query"));
}

/**
 * `values:query` as a query, which Orval generates as a mutation, read in one
 * `values:batch` request with the other cards that start with it. At most
 * `RUNNING_CHARTS` batches run at once, in the order they start.
 */
export function valuesQueryOptions(
	project: string,
	name: string,
	network: Pick<Network, "version_id" | "results_run_id">,
	body: ValueQuery,
) {
	const version = network.version_id ?? undefined;
	return queryOptions({
		...valuesQueryKey(project, name, network, body),
		queryFn: ({ signal }) => readInBatch(project, name, version, body, signal),
	});
}

/**
 * How many components `filter` keeps, grouped by `groupBy`, under the page's conditions;
 * outside the charts' batches and queue.
 */
export function countQueryOptions(
	project: string,
	name: string,
	network: Pick<Network, "version_id" | "results_run_id">,
	filter: ValueFilter,
	groupBy: string[] = [],
	page: readonly FilterCondition[] = [],
) {
	const body: ValueQuery = {
		aggregate: "count",
		group_by: groupBy,
		filter,
		...pageConditions(page),
	};
	const version = network.version_id ?? undefined;
	return queryOptions({
		...valuesQueryKey(project, name, network, body),
		queryFn: ({ signal }) =>
			queryNetworkValues(
				project,
				name,
				body,
				version === undefined ? undefined : { version },
				{ signal },
			),
	});
}

/** A request's `page_conditions`, left out where the page sets none. */
export const pageConditions = (page: readonly FilterCondition[]) =>
	page.length > 0 ? { page_conditions: [...page] } : {};

function valuesQueryKey(
	project: string,
	name: string,
	network: Pick<Network, "version_id" | "results_run_id">,
	body: ValueQuery,
) {
	return {
		// The key pins the version, its run and the body, so an answer never changes.
		staleTime: "static" as const,
		queryKey: [
			// Under the network's own key, so `removePath` on the network reaches it.
			`${getGetNetworkQueryKey(project, name)[0]}/values:query`,
			network.version_id ?? null,
			network.results_run_id ?? null,
			body,
		] as const,
	};
}
