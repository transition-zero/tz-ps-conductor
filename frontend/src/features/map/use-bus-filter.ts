import { useMemo, useState } from "react";
import { DIM, MAP_TYPES, type MapType } from "@/features/map/constants";
import type { MapKeys } from "@/features/map/draft-map";
import { atBuses, type Network } from "@/features/map/network";
import type { Selection } from "@/features/map/selection";
import { holdsKey, memberOf } from "@/features/map/utils";

const byType = <T>(each: (type: MapType) => T) =>
	new Map(MAP_TYPES.map((type) => [type, each(type)]));

/**
 * `counts` and `members` cover each type's drawn components, narrowed to those at the
 * filter's bus while there is one; `members` are tokens of `memberOf`. `flies` holds
 * those with a plotted bus to fly to. `bus` is the filter's bus as drawn, and
 * `setFilter` takes its selection key.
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
			byType(
				(type): ReadonlySet<string> =>
					new Set(drawn.get(type)?.map((name) => memberOf(keys, type, name))),
			),
		[drawn, keys],
	);
	const flies = useMemo(() => {
		const plotted = new Set(network.spots.flatMap((spot) => spot.names));
		return byType(
			(type): ReadonlySet<string> =>
				new Set(
					network.ports[type]
						.filter((each) => each.buses.some((name) => plotted.has(name)))
						.map((each) => memberOf(keys, type, each.name)),
				),
		);
	}, [network, keys]);
	if (chosen !== null && !held) setChosen(null);
	else if (chosen !== null && chosen.at !== selected)
		setChosen(
			selection === null ||
				holdsKey(members.get(selection.type) ?? new Set(), selection.name)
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
