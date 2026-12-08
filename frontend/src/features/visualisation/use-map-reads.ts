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
import { ANSWER_CAP } from "@/features/visualisation/constants";
import {
	type Answered,
	answered,
	type MapRead,
	meanPerStep,
} from "@/features/visualisation/map-views";
import {
	pageConditions,
	valuesQueryOptions,
} from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";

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

const TOO_LARGE = "/problems/query-too-large";
const NOT_SOLVED = "/problems/network-not-solved";
const LAYERS = ["branches", "buses"] as const;

/**
 * Each layer's reads over the card's window, once per window. A read that may play is
 * read without time first; the reads that play then share the finest step that keeps
 * each answer under `ANSWER_CAP` numbers, and one refused as too large is tried once
 * more a step coarser. `silhouette` is the playing layer's mean per step over the whole
 * period.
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
	const span = {
		offset: window?.offset ?? 0,
		limit: window?.length ?? period.length,
	};
	// A network with no snapshots sends no window, which the server would refuse empty.
	const timed = period.length > 0;
	const readable = (layer: MapLayerInput | null) =>
		layer !== null && (solved || !layer.results);
	const planned = LAYERS.flatMap((layer) =>
		readable(layers[layer])
			? (layers[layer]?.reads ?? []).map((read) => ({ layer, read }))
			: [],
	);
	const still = (read: MapRead): ValueQuery => ({
		expression: read.expression,
		group_by: [read.by],
		...(read.aggregate && { aggregate: read.aggregate }),
		...(timed && { time: span }),
		...pageConditions(conditions),
	});
	const options = (body: ValueQuery) =>
		valuesQueryOptions(project, name, network, body);

	// 1. Read without time what may not play, and what never does.
	const first = useQueries({
		queries: planned.map(({ read }) => ({
			...options(still(read)),
			enabled: enabled && read.plays !== "yes",
		})),
	});
	const probed = planned.every(
		({ read }, at) => read.plays !== "check" || first[at]?.isFetched,
	);
	const plays = (at: number) => {
		const read = planned[at]?.read;
		return (
			read?.plays === "yes" ||
			(read?.plays === "check" && first[at]?.data?.varies_over_time === true)
		);
	};

	// 2. Pick the step the playing reads share.
	const playing = planned.flatMap(({ read }, at) => (plays(at) ? [read] : []));
	const widest = Math.max(1, ...playing.map(series));
	const shape = JSON.stringify([layers, window, conditions]);
	const [coarser, setCoarser] = useState<{ shape: string; by: number }>();
	const by = coarser?.shape === shape ? coarser.by : 0;
	const fitted = fittingResolution(
		period,
		window,
		"as-modelled",
		Math.floor(ANSWER_CAP / widest),
	);
	const at = RESOLUTIONS.indexOf(fitted) + by;
	const resolution: Resolution | undefined = RESOLUTIONS[at];
	const starts = resolution && bucketStarts(period, window, resolution);
	const steps = starts?.length ?? span.limit;
	const fits =
		timed &&
		resolution !== undefined &&
		(resolution === "as-modelled" || starts !== undefined) &&
		widest * steps <= ANSWER_CAP;
	const byTime = (read: MapRead): ValueQuery => ({
		...still(read),
		group_by: ["time", read.by],
		time: { ...span, ...(starts && { bucket_starts: starts }) },
		...(starts && { over_time: "mean" }),
	});

	// 3. Read by time what plays.
	const second = useQueries({
		queries: planned.map(({ read }, index) => ({
			...options(byTime(read)),
			enabled: enabled && probed && fits && plays(index),
		})),
	});
	const results = planned.map((_, index) =>
		plays(index) ? second[index] : first[index],
	);
	const tooLarge = results.some(
		(query, index) =>
			plays(index) && problemOf(query?.error)?.type === TOO_LARGE,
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
			plan.layer === layer
				? [{ plan, query: results[index], playing: plays(index) }]
				: [],
		);
		const errors = held.flatMap(({ query }) =>
			query?.error ? [query.error] : [],
		);
		if (errors.some((each) => problemOf(each)?.type === NOT_SOLVED))
			return { status: "no-results" };
		const refusal = errors.find((each) => problemOf(each)?.type === TOO_LARGE);
		if (refusal)
			return { status: "refused", detail: problemOf(refusal)?.detail };
		if (probed && !fits && held.some(({ playing }) => playing))
			return { status: "refused", detail: undefined };
		const [error] = errors;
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
	const outlineFits =
		times !== undefined &&
		wholeSeries * (outlineStarts?.length ?? period.length) <= ANSWER_CAP;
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
			enabled: enabled && outlineFits,
		})),
	});
	return {
		branches,
		buses,
		resolution: resolution ?? "monthly",
		bucketed: starts !== undefined,
		silhouette:
			whole.length > 0 && whole.every(({ data }) => data)
				? meanPerStep(
						whole.flatMap(({ data }) => (data ? [answered(data)] : [])),
					)
				: [],
	};
}
