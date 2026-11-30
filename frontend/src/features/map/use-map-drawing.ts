import { useMemo } from "react";
import { DIM, type MapKind, type MapType } from "@/features/map/constants";
import { clusterIndex, drawZoom, type Fade } from "@/features/map/draw-zoom";
import { type Network, selectedBuses } from "@/features/map/network";
import type { Selection } from "@/features/map/selection";

export function useMapDrawing({
	network,
	zoom,
	hidden,
	selection,
	filterFade,
	tabType,
}: {
	network: Network;
	zoom: number;
	hidden: ReadonlySet<MapKind>;
	selection: Selection | null;
	filterFade: Fade | null;
	tabType: MapType | null;
}) {
	const keep = useMemo(
		() => selectedBuses(network, selection),
		[network, selection],
	);
	const index = useMemo(() => clusterIndex(network, keep), [network, keep]);
	const { ghosts } = network;
	const ghostIndex = useMemo(
		() => (ghosts.markers.length === 0 ? null : clusterIndex(ghosts, keep)),
		[ghosts, keep],
	);
	const tabFade = useMemo(
		() =>
			tabType !== null && tabType !== "buses"
				? {
						lit: new Set(network.ports[tabType].flatMap(({ buses }) => buses)),
						fade: DIM.tab,
						edges: false,
						tab: tabType,
					}
				: null,
		[network, tabType],
	);
	const fade = filterFade ?? tabFade;
	const drawn = useMemo(
		() =>
			drawZoom(network, zoom, index, hidden, selection, fade, keep, ghostIndex),
		[network, zoom, index, hidden, selection, fade, keep, ghostIndex],
	);
	return { index, drawn };
}
