import { useQueries } from "@tanstack/react-query";
import type {
	FilterCondition,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { useRef, useState } from "react";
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
	type LayerData,
	layerData,
	type MapRead,
	meanPerStep,
} from "@/features/visualisation/map-views";
import type {
	BranchView,
	BusView,
	MapValue,
} from "@/features/visualisation/model";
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
	value: MapValue<BranchView | BusView>;
	reads: MapRead[];
	/** Whether the layer reads what only a solve writes. */
	results: boolean;
	/** The unit shown for the unit an answer gives. */
	unitOf: (answered: string | null) => string | null;
}

type Layer = "branches" | "buses";

const TOO_LARGE = "/problems/query-too-large";
const NOT_SOLVED = "/problems/network-not-solved";
const LAYERS: readonly Layer[] = ["branches", "buses"];

/**
 * Each layer's reads over the card's window, once per window. A read that may play is
 * read without time first; the reads that play then share the finest step that keeps
 * each answer under `ANSWER_CAP` numbers, and one refused as too large is tried once
 * more a step coarser. `silhouette` is the playing layer's mean per step over the whole
 * period. While a new window loads, every layer and the frame (window, resolution,
 * silhouette) stay as last drawn, so one timestamp never labels two windows; a new value
 * is never drawn with the old one's.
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
	layers: Record<Layer, MapLayerInput | null>;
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
	const retrying =
		tooLarge &&
		by === 0 &&
		next !== undefined &&
		bucketStarts(period, window, next) !== undefined;
	if (retrying) setCoarser({ shape, by: 1 });

	const statusOf = (layer: Layer): LayerStatus => {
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
	const outline =
		branches.status === "ready" && branches.plays
			? branches
			: buses.status === "ready" && buses.plays
				? buses
				: undefined;
	const outlined =
		outline?.reads.filter(
			({ read, answer }) => read.role === "value" && answer.starts !== null,
		) ?? [];
	const times = parseLabels(period);
	const wholeSeries = Math.max(1, ...outlined.map(({ read }) => series(read)));
	const outlineStep = fittingResolution(
		period,
		null,
		automaticResolutionOf(times, period.length, null, stripWidth),
		Math.floor(ANSWER_CAP / wholeSeries),
	);
	const outlineStarts = bucketStarts(period, null, outlineStep);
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
	const silhouette =
		whole.length > 0 && whole.every(({ data }) => data)
			? meanPerStep(whole.flatMap(({ data }) => (data ? [answered(data)] : [])))
			: [];

	// 4. Hold the last frame while a new window loads.
	const loaded = { branches, buses };
	const last = useRef<
		Partial<Record<Layer, { key: string; status: LayerStatus }>>
	>({});
	const readsKey = (layer: Layer) =>
		JSON.stringify([
			layers[layer]?.reads ?? null,
			conditions,
			network.version_id,
			network.results_run_id,
		]);
	const heldFor = (layer: Layer) => {
		const held = last.current[layer];
		return held?.key === readsKey(layer) && held.status.status === "ready"
			? held.status
			: undefined;
	};
	// A refusal about to be read coarser holds too: React drops this render's output.
	const holding =
		retrying ||
		LAYERS.some(
			(layer) =>
				loaded[layer].status === "loading" && heldFor(layer) !== undefined,
		);
	const settled = (layer: Layer): LayerStatus => {
		const held = heldFor(layer);
		if (holding && held) return held;
		// A fresh answer may sit on a new step grid; it waits for the held layer's.
		if (holding && loaded[layer].status === "ready")
			return { status: "loading" };
		if (!holding)
			last.current[layer] = { key: readsKey(layer), status: loaded[layer] };
		return loaded[layer];
	};

	// 5. Work out each layer's data again only when an answer or its value changes, not
	// on each step the card draws.
	const cache = useRef(
		new Map<Layer, { answers: unknown[]; key: string; data: LayerData }>(),
	);
	const layerOf = (layer: Layer) => {
		const status = settled(layer);
		const input = layers[layer];
		if (input === null || status.status !== "ready") return { status };
		const answers = status.reads.map(({ answer }) => answer);
		const key = JSON.stringify([input.value, input.unitOf(null)]);
		const held = cache.current.get(layer);
		if (
			held?.key === key &&
			held.answers.length === answers.length &&
			held.answers.every((answer, at) => answer === answers[at])
		)
			return { status, data: held.data };
		const data = layerData(
			input.value,
			status.reads,
			status.plays,
			input.unitOf,
		);
		cache.current.set(layer, { answers, key, data });
		return { status, data };
	};
	const shown = { branches: layerOf("branches"), buses: layerOf("buses") };
	const fresh = {
		window,
		resolution: resolution ?? ("monthly" as const),
		bucketed: starts !== undefined,
		silhouette,
	};
	const frame = useRef(fresh);
	if (!holding) frame.current = fresh;
	return { ...shown, ...frame.current };
}
