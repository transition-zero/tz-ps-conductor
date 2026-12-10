import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import type {
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { bucketStarts } from "@/components/chart";
import { formatLabel, snapshotStep } from "@/components/chart/time";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { answered } from "@/features/visualisation/map-views";
import {
	at,
	type Block,
	type BusUnits,
	CARRIER_COLOURS,
	FALLBACK_COLOURS,
	type Facet,
	IMPORTS,
	IMPORTS_COLOUR,
} from "@/features/visualisation/merit-order";
import type { LinkedMapFrame } from "@/features/visualisation/use-linked-map";
import { valuesQueryOptions } from "@/features/visualisation/values-query";

/**
 * The merit order of each of `picked` at the map's step: its reads over the map's window,
 * the scales that hold across the window, and the blocks of the step shown.
 */
export function useMeritOrder(
	network: Network,
	frame: LinkedMapFrame,
	picked: readonly BusUnits[],
) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const period = network.timesteps ?? [];
	const map = useQuery(
		networkMapQueryOptions(project, name, network.version_id ?? undefined),
	);
	const buses = picked.map(({ bus }) => bus);
	const colourOf = useMemo(() => {
		const colours = new Map<string, string>();
		const carriers = map.data?.carriers;
		carriers?.name.forEach((carrier, at) => {
			const colour = carriers.color[at];
			if (colour) colours.set(carrier, colour);
		});
		let next = 0;
		return (carrier: string) => {
			if (carrier === IMPORTS) return IMPORTS_COLOUR;
			let colour =
				CARRIER_COLOURS[carrier.toLocaleLowerCase()] ?? colours.get(carrier);
			if (!colour) {
				colour = FALLBACK_COLOURS[next % FALLBACK_COLOURS.length] ?? "#888";
				next += 1;
				colours.set(carrier, colour);
			}
			return colour;
		};
	}, [map.data]);

	// The map's own steps: its bucket starts at its resolution, or one mean over a still
	// map's window.
	const offset = frame.window?.offset ?? 0;
	const limit = frame.window?.length ?? period.length;
	const starts = frame.plays
		? bucketStarts(period, frame.window, frame.resolution)
		: [offset];
	const time = {
		offset,
		limit,
		...(starts && { bucket_starts: starts }),
	};
	const timed = period.length > 0;
	const byTime = (
		expression: string,
		type: string,
		by: "component" | "bus",
	): ValueQuery => ({
		expression,
		group_by: timed ? ["time", by] : [by],
		...(by === "bus" && { aggregate: "sum" }),
		...(timed && { time, over_time: "mean" }),
		filter: {
			component_type: type,
			conditions: [{ key: "bus", operator: "in", values: buses }],
		},
	});
	// A bus's own values cannot be filtered by its name, so these read every bus.
	const everyBus = (expression: string): ValueQuery => ({
		expression,
		group_by: timed ? ["time", "component"] : ["component"],
		...(timed && { time, over_time: "mean" }),
	});
	const bodies: ValueQuery[] = [
		byTime("Generator.marginal_cost", "Generator", "component"),
		byTime(
			"Generator.p_nom_opt * Generator.p_max_pu",
			"Generator",
			"component",
		),
		byTime("Generator.p", "Generator", "component"),
		byTime("Load.p", "Load", "bus"),
		everyBus("Bus.marginal_price"),
		// Generation less load at the bus: below zero, the bus imports the difference.
		everyBus("Bus.p"),
	];
	const reads = useQueries({
		queries: bodies.map((body) => ({
			...valuesQueryOptions(project, name, network, body),
			enabled: buses.length > 0,
		})),
	});
	const failed = reads.find((read) => read.isError);
	const answers = reads.map((read) =>
		read.data ? answered(read.data as GroupedValues) : undefined,
	);
	const [costs, available, dispatch, loads, prices, netExports] = answers;

	// The y scale holds across steps and buses, and each bus's x scale across steps, so
	// a frame moves without the axes jumping.
	const scales = useMemo(() => {
		if (!costs || !available) return undefined;
		let top = 0;
		let bottom = 0;
		const widths = new Map<string, number>();
		const shownPrices = picked.flatMap(
			({ bus }) => prices?.values.get(bus) ?? [],
		);
		for (const value of [...[...costs.values.values()].flat(), ...shownPrices])
			if (value != null) {
				top = Math.max(top, value);
				bottom = Math.min(bottom, value);
			}
		for (const { bus, units } of picked) {
			const net = netExports?.values.get(bus);
			let widest = 0;
			const steps = Math.max(
				1,
				net?.length ?? 0,
				...units.map(({ name }) => available.values.get(name)?.length ?? 0),
			);
			for (let step = 0; step < steps; step += 1) {
				let total = Math.max(0, -(at(net, step) ?? 0));
				for (const { name } of units)
					total += Math.max(0, at(available.values.get(name), step) ?? 0);
				widest = Math.max(widest, total);
			}
			for (const value of loads?.values.get(bus) ?? [])
				widest = Math.max(widest, value ?? 0);
			widths.set(bus, widest || 1);
		}
		return { top: top || 1, bottom, widths };
	}, [costs, available, prices, loads, netExports, picked]);

	const step = frame.plays ? frame.step : 0;
	const facets: Facet[] = picked.map(({ bus, units }) => {
		const price = at(prices?.values.get(bus), step) ?? null;
		const net = at(netExports?.values.get(bus), step) ?? 0;
		const blocks: Block[] = units
			.map(({ name, carrier }) => ({
				name,
				carrier,
				cost: at(costs?.values.get(name), step) ?? 0,
				available: Math.max(0, at(available?.values.get(name), step) ?? 0),
				dispatch: Math.max(0, at(dispatch?.values.get(name), step) ?? 0),
			}))
			.filter(({ available }) => available > 0);
		// An import takes the bus's price: what the power it brings in costs at this bus.
		if (net < 0)
			blocks.push({
				name: t`Imports`,
				carrier: IMPORTS,
				cost: price ?? 0,
				available: -net,
				dispatch: -net,
			});
		blocks.sort(
			(a, b) =>
				a.cost - b.cost ||
				Number(a.carrier === IMPORTS) - Number(b.carrier === IMPORTS) ||
				a.name.localeCompare(b.name),
		);
		return {
			bus,
			blocks,
			price,
			load: at(loads?.values.get(bus), step) ?? null,
			exports: Math.max(0, net),
		};
	});
	const stamp = frame.plays ? frame.starts[frame.step] : undefined;
	const hourly = (snapshotStep(period) ?? 0) < 86_400_000;
	const when =
		stamp === undefined
			? t`Mean over the map's window`
			: formatLabel(i18n, period[stamp] ?? "", {
					hour: frame.resolution === "as-modelled" && hourly,
				});
	const carriers = [
		...new Set(
			facets.flatMap(({ blocks }) =>
				blocks.flatMap((block) =>
					block.carrier === IMPORTS ? [] : [block.carrier],
				),
			),
		),
	];
	const imports = facets.some(({ blocks }) =>
		blocks.some(({ carrier }) => carrier === IMPORTS),
	);
	const costUnit = costs?.unit ?? "";
	return {
		failed: failed !== undefined,
		loading: answers.some((answer) => answer === undefined),
		scales,
		facets,
		colourOf,
		costUnit,
		when,
		carriers,
		imports,
	};
}
