import { useMemo } from "react";
import {
	axisFingerprint,
	type SeriesAddress,
	type SeriesCells,
} from "@/features/drafts/series-draft";
import { updateSeries } from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { withCells, withoutCells } from "@/features/series/cell-edits";

export interface SeriesWrites {
	// One draft change, which one Undo takes back.
	write: (cells: Readonly<SeriesCells>) => void;
	revert: (indices: readonly string[]) => void;
	// Writes again an edit whose write failed, and records no step for Undo.
	retry: () => void;
}

/** Cell edits to the series at `address`, made on `baseVersion` along `labels`. */
export function useSeriesWrites({
	project,
	network,
	baseVersion,
	address,
	labels,
}: {
	project: string;
	network: string;
	baseVersion: string;
	address: SeriesAddress;
	labels: readonly string[];
}): SeriesWrites {
	const { type, attribute, component } = address;
	return useMemo(() => {
		const at = { type, attribute, component };
		const undoable = (change: () => number | undefined) =>
			useDraftUndo.getState().undoable(project, network, change);
		return {
			write: (cells) => {
				if (Object.keys(cells).length === 0) return;
				const axis = axisFingerprint(labels);
				undoable(() =>
					updateSeries(project, network, baseVersion, at, (part, there) =>
						withCells(part, there, cells, axis),
					),
				);
			},
			revert: (indices) =>
				undoable(() =>
					updateSeries(project, network, baseVersion, at, (part, there) =>
						withoutCells(part, there, indices),
					),
				),
			retry: () => {
				updateSeries(project, network, baseVersion, at, (part) => part);
			},
		};
	}, [project, network, baseVersion, type, attribute, component, labels]);
}
