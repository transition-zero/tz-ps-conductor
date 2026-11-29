import { useMemo, useState } from "react";
import { DIM, MAP_TYPES, type MapType } from "@/features/map/constants";
import type { MapKeys } from "@/features/map/draft-map";
import { atBuses, type Network } from "@/features/map/network";
import type { Selection } from "@/features/map/selection";
import { holdsKey, memberOf } from "@/features/map/utils";

type Port = Network["ports"][MapType][number];

// A branch flies as the canvas draws it: from a plotted first end to another plotted
// end, which may share its spot.
const BRANCH: Partial<Record<MapType, string>> = {
	lines: "line",
	transformers: "transformer",
	links: "link",
};

const byType = <T>(each: (type: MapType) => T) =>
	new Map(MAP_TYPES.map((type) => [type, each(type)]));

/**
 * `counts` covers each type's drawn components, narrowed to those at the filter's bus
 * while there is one; `members` holds those as tokens of `memberOf`, and is null without
 * a filter. `flies` holds the components the canvas draws. `bus` is the filter's bus as
 * drawn, and `setFilter` takes its selection key.
 */
export function useBusFilter(
	network: Network,
	keys: MapKeys,
	selected: string | undefined,
	selection: Selection | null,
) {
	const [chosen, setChosen] = useState<{
		bus: string;
		at: string | undefined;
	} | null>(null);
	const setFilter = (bus: string | null) =>
		setChosen(bus === null ? null : { bus, at: selected });
	const bus =
		chosen === null ? null : (keys.drawnOf("buses", chosen.bus) ?? null);
	const held = useMemo(
		() => bus !== null && network.ports.buses.some(({ name }) => name === bus),
		[network, bus],
	);
	const drawn = useMemo(
		() =>
			byType((type) =>
				bus === null
					? network.ports[type].map(({ name }) => name)
					: [...atBuses(network, type, new Set([bus]))],
			),
		[network, bus],
	);
	const members = useMemo(
		() =>
			bus === null
				? null
				: byType(
						(type): ReadonlySet<string> =>
							new Set(
								drawn.get(type)?.map((name) => memberOf(keys, type, name)),
							),
					),
		[bus, drawn, keys],
	);
	const flies = useMemo(() => {
		const plotted = new Set(network.spots.flatMap((spot) => spot.names));
		const drawsAt = (type: MapType, { name, buses }: Port) => {
			const kind = BRANCH[type];
			if (kind === undefined) return buses.some((bus) => plotted.has(bus));
			const [from = "", ...to] = network.endsOf.get(`${kind} ${name}`) ?? [];
			return plotted.has(from) && to.some((bus) => plotted.has(bus));
		};
		return byType(
			(type): ReadonlySet<string> =>
				new Set(
					network.ports[type]
						.filter((each) => drawsAt(type, each))
						.map((each) => memberOf(keys, type, each.name)),
				),
		);
	}, [network, keys]);
	if (chosen !== null && !held) setChosen(null);
	else if (chosen !== null && chosen.at !== selected)
		setChosen(
			selection === null ||
				holdsKey(members?.get(selection.type) ?? new Set(), selection.name)
				? { ...chosen, at: selected }
				: null,
		);
	const filterFade = useMemo(
		() =>
			bus === null
				? null
				: { lit: new Set([bus]), fade: DIM.filter, edges: true },
		[bus],
	);
	const counts = (type: MapType) => drawn.get(type)?.length ?? 0;
	return { bus, counts, members, flies, filterFade, setFilter };
}
