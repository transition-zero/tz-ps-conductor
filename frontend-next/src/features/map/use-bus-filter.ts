import { useMemo, useState } from "react";
import { DIM, MAP_TYPES } from "@/features/map/constants";
import { atBuses, type Network } from "@/features/map/network";
import type { Selection } from "@/features/map/selection";

export function useBusFilter(
	network: Network,
	selected: string | undefined,
	selection: Selection | null,
) {
	const [chosen, setChosen] = useState<{
		bus: string;
		at: string | undefined;
	} | null>(null);
	const setFilter = (bus: string | null) =>
		setChosen(bus === null ? null : { bus, at: selected });
	const bus = chosen?.bus ?? null;
	const held = useMemo(
		() => bus !== null && network.ports.buses.some(({ name }) => name === bus),
		[network, bus],
	);
	const filtered = useMemo(
		() =>
			bus === null
				? null
				: new Map(
						MAP_TYPES.map((each) => [
							each,
							atBuses(network, each, new Set([bus])),
						]),
					),
		[network, bus],
	);
	if (chosen !== null && !held) setChosen(null);
	else if (chosen !== null && chosen.at !== selected)
		setChosen(
			selection === null || filtered?.get(selection.type)?.has(selection.name)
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
	return { bus, filtered, filterFade, setFilter };
}
