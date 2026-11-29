import { useMemo, useState } from "react";
import { DIM, MAP_TYPES, type MapType } from "@/features/map/constants";
import type { MapKeys } from "@/features/map/draft-map";
import { atBuses, type Network } from "@/features/map/network";
import type { Selection } from "@/features/map/selection";

/**
 * `members` holds, by selection key, each type's drawn components, narrowed to those at
 * the filter's bus while there is one; the table's rows and the tab counts both read it.
 * `bus` is the filter's bus as drawn, and `setFilter` takes its selection key.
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
	const bus = chosen === null ? null : keys.drawnOf("buses", chosen.bus);
	const held = useMemo(
		() => bus !== null && network.ports.buses.some(({ name }) => name === bus),
		[network, bus],
	);
	const members = useMemo(
		() =>
			new Map<MapType, ReadonlySet<string>>(
				MAP_TYPES.map((each) => [
					each,
					new Set(
						[
							...(bus === null
								? network.ports[each].map(({ name }) => name)
								: atBuses(network, each, new Set([bus]))),
						].map((name) => keys.keyOf(each, name)),
					),
				]),
			),
		[network, keys, bus],
	);
	if (chosen !== null && !held) setChosen(null);
	else if (chosen !== null && chosen.at !== selected)
		setChosen(
			selection === null || members.get(selection.type)?.has(selection.name)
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
	return { bus, members, filterFade, setFilter };
}
