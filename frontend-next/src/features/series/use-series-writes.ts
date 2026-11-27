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
	// Takes out the typed cells at `indices` and writes `cells`, as one draft change.
	// Its Undo outlives a draft the change empties, until anything else writes.
	revert: (indices: readonly string[], cells?: Readonly<SeriesCells>) => void;
	// Writes again an edit whose write failed, and records no step for Undo.
	retry: () => void;
}

/**
 * Cell edits to the series at `address`, made on `baseVersion` along `labels`: a write
 * whose draft rests on another version or axis, or no longer holds the create it began
 * on, writes nothing.
 */
export function useSeriesWrites({
	project,
	network,
	baseVersion,
	address,
	labels,
	createId,
}: {
	project: string;
	network: string;
	baseVersion: string;
	address: SeriesAddress;
	labels: readonly string[];
	// The draft's create of the component, where it creates it.
	createId?: string;
}): SeriesWrites {
	const { type, attribute, component } = address;
	return useMemo(() => {
		const at = { type, attribute, component };
		const undoable = (change: () => number | undefined, keepEmptied = false) =>
			useDraftUndo.getState().undoable(project, network, change, keepEmptied);
		const axis = axisFingerprint(labels);
		return {
			write: (cells) => {
				if (Object.keys(cells).length === 0) return;
				undoable(() =>
					updateSeries(
						project,
						network,
						baseVersion,
						at,
						(part, there) => withCells(part, there, cells, axis),
						undefined,
						createId,
					),
				);
			},
			revert: (indices, cells = {}) =>
				undoable(
					() =>
						updateSeries(
							project,
							network,
							baseVersion,
							at,
							(part, there) =>
								withCells(
									withoutCells(part, there, indices, axis),
									there,
									cells,
									axis,
								),
							undefined,
							createId,
						),
					true,
				),
			retry: () => {
				updateSeries(project, network, baseVersion, at, (part) => part);
			},
		};
	}, [
		project,
		network,
		baseVersion,
		type,
		attribute,
		component,
		labels,
		createId,
	]);
}
