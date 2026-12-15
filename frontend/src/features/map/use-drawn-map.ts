import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import type { MapData } from "@/features/map/map-reads";
import { drawDraft, drawNetwork, type MapFormat } from "@/features/map/network";
import type { DraftMapRead } from "@/features/map/use-draft-map";

/**
 * `source` is the saved `map` when there is no draft or it is stale, the drafted map once
 * it is read, and undefined while it is not.
 */
export function useDrawnMap(map: MapData | undefined, draft: DraftMapRead) {
	const { t, i18n } = useLingui();
	const drafted = draft.status === "drafted" ? draft.data : undefined;
	const source =
		draft.status === "saved" || draft.status === "stale" ? map : drafted?.map;
	const format = useMemo(
		(): MapFormat => ({
			count: (count) => i18n.number(count),
			buses: (count) => t`${plural(count, { one: "# bus", other: "# buses" })}`,
		}),
		[i18n, t],
	);
	const base = drafted?.base;
	const saved = useMemo(
		() => (base === undefined ? null : drawNetwork(base, format)),
		[base, format],
	);
	const drawn = useMemo(() => {
		if (source === undefined) return null;
		const network = drawNetwork(source, format);
		return drafted !== undefined && saved !== null
			? drawDraft(network, saved, drafted)
			: network;
	}, [source, format, drafted, saved]);
	return { source, drawn };
}
