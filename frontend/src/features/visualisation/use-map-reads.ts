import { useQueries } from "@tanstack/react-query";
import type {
	FilterCondition,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { useState } from "react";
import {
	automaticResolutionOf,
	bucketStarts,
	type ChartWindow,
	parseLabels,
	type Resolution,
} from "@/components/chart";
import { fittingResolution, RESOLUTIONS } from "@/components/chart/time";
import {
	type Answered,
	answered,
	type MapRead,
} from "@/features/visualisation/map-views";
import {
	pageConditions,
	valuesQueryOptions,
} from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";

/** The most numbers one playing answer may hold: its series times its steps. */
export const ANSWER_CAP = 200_000;

export type LayerStatus =
	| { status: "off" }
	| { status: "no-results" }
	| { status: "loading" }
	| { status: "refused"; detail: string | undefined }
	| { status: "failed"; error: unknown; retry: () => void }
	| {
			status: "ready";
			plays: boolean;
			reads: { read: MapRead; answer: Answered }[];
	  };

export interface MapLayerInput {
	reads: MapRead[];
	/** Whether the layer reads what only a solve writes. */
	results: boolean;
}

interface Planned {
	layer: "branches" | "buses";
	read: MapRead;
	body: ValueQuery;
	/** The read by time a check sends once its first answer varies. */
	again?: ValueQuery;
}

const TOO_LARGE = "/problems/query-too-large";
const NOT_SOLVED = "/problems/network-not-solved";

/**
 * Each layer's reads over the card's window, once per window: a read that plays groups by
 * time at the finest step that keeps its answer under `ANSWER_CAP` numbers, one that may
 * play is read without time first, and a read refused as too large is tried once more a
 * step coarser. `silhouette` is the playing layer's mean per step over the whole period.
 */
export function useMapReads({
	network,
	layers,
	window,
	conditions,
	series,
	enabled,
	stripWidth,
}: {
	network: Network;
	layers: Record<"branches" | "buses", MapLayerInput | null>;
	window: ChartWindow | null;
	conditions: readonly FilterCondition[];
	/** How many series a read grouped as `read.by` over `read.type` can return. */
	series: (read: MapRead) => number;
	enabled: boolean;
	stripWidth: number;
}) {
	const { project, name } = network;
	const period = network.timesteps ?? [];
	const solved = network.results_run_id != null;
	const offset = window?.offset ?? 0;
	const length = window?.length ?? period.length;
	const span = { offset, limit: length };
	const order = ["branches", "buses"] as const;
	const readable = (layer: MapLayerInput | null) =>
		layer !== null && (solved || !layer.results);
	const playing = order.flatMap((key) =>
		readable(layers[key])
			? (layers[key]?.reads ?? []).filter(({ plays }) => plays !== "no")
			: [],
	);
	const widest = Math.max(1, ...playing.map(series));
	const fitted = fittingResolution(
		period,
		window,
		"as-modelled",
		Math.floor(ANSWER_CAP / widest),
	);
	// A resolution steps down once more only when the server refuses the answer.
	const shape = JSON.stringify([layers, window, conditions]);
	const [coarser, setCoarser] = useState<{ shape: string; by: number }>();
	const by = coarser?.shape === shape ? coarser.by : 0;
	const at = RESOLUTIONS.indexOf(fitted) + by;
	const resolution: Resolution | undefined = RESOLUTIONS[at];
	const starts = resolution && bucketStarts(period, window, resolution);
	const canStep =
		resolution === "as-modelled" ||
		(resolution !== undefined && starts !== undefined);
	const bucketed = starts !== undefined;
	const byTime = (read: MapRead): ValueQuery => ({
		...still(read),
		group_by: ["time", read.by],
		time: { ...span, ...(starts && { bucket_starts: starts }) },
		...(bucketed && { over_time: "mean" }),
	});
	const still = (read: MapRead): ValueQuery => ({
		expression: read.expression,
		group_by: [read.by],
		...(read.aggregate && { aggregate: read.aggregate }),
		time: span,
		...pageConditions(conditions),
	});
	const planned: Planned[] = order.flatMap((layer) => {
		const input = layers[layer];
		if (!readable(input)) return [];
		return (input?.reads ?? []).map((read) =>
			read.plays === "yes"
				? { layer, read, body: byTime(read) }
				: read.plays === "check"
					? { layer, read, body: still(read), again: byTime(read) }
					: { layer, read, body: still(read) },
		);
	});
	const options = (body: ValueQuery) =>
		valuesQueryOptions(project, name, network, body);
	const first = useQueries({
		queries: planned.map(({ body, read }) => ({
			...options(body),
			enabled: enabled && (read.plays !== "yes" || canStep),
		})),
	});
	const second = useQueries({
		queries: planned.map(({ again }, index) => ({
			...options(again ?? planned[index]?.body ?? {}),
			enabled:
				enabled &&
				canStep &&
				again !== undefined &&
				first[index]?.data?.varies_over_time === true,
		})),
	});
	const results = planned.map((plan, index) => {
		const probe = first[index];
		const varies = plan.again !== undefined && probe?.data?.varies_over_time;
		return varies ? second[index] : probe;
	});
	const tooLarge = results.some(
		(query, index) =>
			planned[index]?.body !== undefined &&
			problemOf(query?.error)?.type === TOO_LARGE &&
			(planned[index]?.read.plays === "yes" ||
				first[index]?.data?.varies_over_time === true),
	);
	const next = RESOLUTIONS[at + 1];
	if (
		tooLarge &&
		by === 0 &&
		next !== undefined &&
		bucketStarts(period, window, next) !== undefined
	)
		setCoarser({ shape, by: 1 });

	const statusOf = (layer: "branches" | "buses"): LayerStatus => {
		const input = layers[layer];
		if (input === null || input.reads.length === 0) return { status: "off" };
		if (!readable(input)) return { status: "no-results" };
		const held = planned.flatMap((plan, index) =>
			plan.layer === layer ? [{ plan, query: results[index] }] : [],
		);
		const errors = held.flatMap(({ query }) =>
			query?.error ? [query.error] : [],
		);
		const [error] = errors;
		if (errors.some((each) => problemOf(each)?.type === NOT_SOLVED))
			return { status: "no-results" };
		const refusal = errors.find((each) => problemOf(each)?.type === TOO_LARGE);
		if (refusal)
			return { status: "refused", detail: problemOf(refusal)?.detail };
		if (!canStep && held.some(({ plan }) => plan.read.plays === "yes"))
			return { status: "refused", detail: undefined };
		if (error !== undefined)
			return {
				status: "failed",
				error,
				retry: () => {
					for (const { query } of held)
						if (query?.isError) void query.refetch();
				},
			};
		const reads = held.flatMap(({ plan, query }) =>
			query?.data ? [{ read: plan.read, answer: answered(query.data) }] : [],
		);
		if (reads.length < held.length) return { status: "loading" };
		return {
			status: "ready",
			plays: reads.some(({ answer }) => answer.starts !== null),
			reads,
		};
	};
	const branches = statusOf("branches");
	const buses = statusOf("buses");

	// The strip's outline: the playing layer's value reads over the whole period.
	const shown =
		branches.status === "ready" && branches.plays
			? branches
			: buses.status === "ready" && buses.plays
				? buses
				: undefined;
	const outlined =
		shown?.reads.filter(
			({ read, answer }) => read.role === "value" && answer.starts !== null,
		) ?? [];
	const times = parseLabels(period);
	const wholeSeries = Math.max(1, ...outlined.map(({ read }) => series(read)));
	const outline = fittingResolution(
		period,
		null,
		automaticResolutionOf(times, period.length, null, stripWidth),
		Math.floor(ANSWER_CAP / wholeSeries),
	);
	const outlineStarts = bucketStarts(period, null, outline);
	const whole = useQueries({
		queries: outlined.map(({ read }) => ({
			...options({
				...still(read),
				group_by: ["time", read.by],
				time: {
					offset: 0,
					limit: period.length,
					...(outlineStarts && { bucket_starts: outlineStarts }),
				},
				...(outlineStarts && { over_time: "mean" }),
			}),
			enabled: enabled && times !== undefined,
		})),
	});
	const silhouette = meanPerStep(
		whole.flatMap(({ data }) => (data ? [answered(data)] : [])),
	);
	return {
		branches,
		buses,
		resolution: resolution ?? "monthly",
		bucketed,
		silhouette:
			whole.length > 0 && whole.every(({ data }) => data) ? silhouette : [],
	};
}

/** The mean of every series with a value at each step, unweighted. */
export function meanPerStep(answers: readonly Answered[]): number[] {
	const sums: number[] = [];
	const counts: number[] = [];
	for (const { values } of answers)
		for (const series of values.values())
			series.forEach((value, step) => {
				if (value === null) return;
				sums[step] = (sums[step] ?? 0) + Math.abs(value);
				counts[step] = (counts[step] ?? 0) + 1;
			});
	return Array.from(sums, (sum, step) => (sum ?? 0) / (counts[step] || 1));
}
